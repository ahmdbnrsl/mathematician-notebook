#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
fn main() {
    use sigmath_runtime_provisioner::{
        gui,
        manifest::{
            ProvisioningPhase, RuntimeKind, load_provisioning_manifest, verify_installed_app_bundle,
        },
        transaction::{
            ProvisionOptions, inspect_runtime, provision_runtime, uninstall_managed_runtime,
        },
    };
    use std::{path::PathBuf, process::ExitCode, sync::atomic::AtomicBool};

    let args: Vec<String> = std::env::args().skip(1).collect();
    let local_app_data = std::env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);

    if args.is_empty() {
        let Some(base) = local_app_data else {
            eprintln!("LOCALAPPDATA environment variable is unavailable.");
            std::process::exit(2);
        };
        gui::run(base);
        return;
    }

    let code = run_cli(&args, local_app_data);
    if code != ExitCode::SUCCESS {
        std::process::exit(1);
    }

    fn parse_targets(val: &str) -> Result<Vec<RuntimeKind>, String> {
        match val {
            "python" => Ok(vec![RuntimeKind::Python]),
            "lean" => Ok(vec![RuntimeKind::Lean]),
            "all" => Ok(vec![RuntimeKind::Python, RuntimeKind::Lean]),
            other => Err(format!(
                "Unsupported runtime target '{other}' (expected python, lean, or all)"
            )),
        }
    }

    fn run_cli(args: &[String], local_app_data: Option<PathBuf>) -> ExitCode {
        let json_mode = args.iter().any(|a| a == "--json");
        let consent = args.iter().any(|a| a == "--consent");
        let recover = args.iter().any(|a| a == "--recover");
        let confirm = args.iter().any(|a| a == "--confirm");

        if args.iter().any(|a| a == "--help" || a == "-h") {
            println!(
                "Sigmath Runtime Provisioner\n\
                 Usage:\n\
                   sigmath-runtime-provisioner.exe                                  (launch native GUI)\n\
                   sigmath-runtime-provisioner.exe --status [--json]\n\
                   sigmath-runtime-provisioner.exe --install python|lean|all --consent [--recover] [--json]\n\
                   sigmath-runtime-provisioner.exe --uninstall-managed-runtimes --target python|lean|all --confirm [--json]\n\
                   sigmath-runtime-provisioner.exe --verify-app-bundle <dir> [--json]"
            );
            return ExitCode::SUCCESS;
        }

        if let Some(pos) = args.iter().position(|a| a == "--verify-app-bundle") {
            let Some(dir) = args.get(pos + 1) else {
                eprintln!("Missing directory argument after --verify-app-bundle");
                return ExitCode::FAILURE;
            };
            match verify_installed_app_bundle(&PathBuf::from(dir)) {
                Ok(report) => {
                    if json_mode {
                        println!("{}", serde_json::to_string_pretty(&report).unwrap());
                    } else {
                        println!(
                            "Verified {} artifacts in {} (build_bound_siblings={}, scope: {}).",
                            report.verified_artifacts,
                            report.app_dir,
                            report.build_bound_siblings_verified,
                            report.verification_scope
                        );
                    }
                    return ExitCode::SUCCESS;
                }
                Err(err) => {
                    if json_mode {
                        println!("{}", serde_json::json!({ "ok": false, "error": err }));
                    } else {
                        eprintln!("App bundle verification failed: {err}");
                    }
                    return ExitCode::FAILURE;
                }
            }
        }

        let Some(base) = local_app_data else {
            eprintln!("LOCALAPPDATA environment variable is unavailable.");
            return ExitCode::FAILURE;
        };

        if args.iter().any(|a| a == "--status") {
            let py = inspect_runtime(&base, RuntimeKind::Python);
            let lean = inspect_runtime(&base, RuntimeKind::Lean);
            if json_mode {
                let manifest = load_provisioning_manifest().ok();
                println!(
                    "{}",
                    serde_json::to_string_pretty(&serde_json::json!({
                        "local_app_data": base.display().to_string(),
                        "manifest_version": manifest.map(|m| m.version),
                        "python": py,
                        "lean": lean,
                    }))
                    .unwrap()
                );
            } else {
                println!("Python: {} — {}", py.status_label, py.detail);
                println!("Lean:   {} — {}", lean.status_label, lean.detail);
            }
            return ExitCode::SUCCESS;
        }

        if let Some(pos) = args.iter().position(|a| a == "--install") {
            let Some(target_arg) = args.get(pos + 1) else {
                eprintln!("Missing target after --install (python|lean|all)");
                return ExitCode::FAILURE;
            };
            let targets = match parse_targets(target_arg) {
                Ok(t) => t,
                Err(e) => {
                    eprintln!("{e}");
                    return ExitCode::FAILURE;
                }
            };
            let cancel = AtomicBool::new(false);
            let mut results = Vec::new();
            let mut all_ok = true;
            for kind in targets {
                let opts = ProvisionOptions::new(base.clone(), kind, consent, recover);
                let res = provision_runtime(&opts, &cancel, |ev| {
                    if !json_mode {
                        println!(
                            "[{}] {} ({}%): {}",
                            ev.kind.as_str(),
                            ev.phase.label(),
                            ev.percent,
                            ev.detail
                        );
                    }
                });
                if res.phase != ProvisioningPhase::Ready {
                    all_ok = false;
                }
                results.push(res);
            }
            if json_mode {
                println!("{}", serde_json::to_string_pretty(&results).unwrap());
            } else {
                for r in &results {
                    println!(
                        "{}: {} ({}) — {}",
                        r.kind.display_name(),
                        r.phase.label(),
                        r.action,
                        r.detail
                    );
                }
            }
            return if all_ok {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            };
        }

        if args.iter().any(|a| a == "--uninstall-managed-runtimes") {
            let target_arg = args
                .iter()
                .position(|a| a == "--target")
                .and_then(|p| args.get(p + 1))
                .map(String::as_str)
                .unwrap_or("all");
            let targets = match parse_targets(target_arg) {
                Ok(t) => t,
                Err(e) => {
                    eprintln!("{e}");
                    return ExitCode::FAILURE;
                }
            };
            let mut outcomes = Vec::new();
            let mut ok = true;
            for kind in targets {
                match uninstall_managed_runtime(&base, kind, confirm, false) {
                    Ok(msg) => outcomes.push(serde_json::json!({
                        "kind": kind.as_str(),
                        "ok": true,
                        "detail": msg
                    })),
                    Err(err) => {
                        ok = false;
                        outcomes.push(serde_json::json!({
                            "kind": kind.as_str(),
                            "ok": false,
                            "detail": err
                        }));
                    }
                }
            }
            if json_mode {
                println!("{}", serde_json::to_string_pretty(&outcomes).unwrap());
            } else {
                for o in &outcomes {
                    println!("{}", o["detail"].as_str().unwrap_or(""));
                }
            }
            return if ok {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            };
        }

        eprintln!("Unknown arguments. Pass --help for usage.");
        ExitCode::FAILURE
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("Sigmath Runtime Provisioner requires Windows x64.");
}

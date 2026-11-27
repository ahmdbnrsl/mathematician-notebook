use std::{env, fs, path::PathBuf};

fn main() {
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg-bins=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg-bins=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
        );
    }
    println!("cargo:rerun-if-env-changed=SIGMATH_EXPECTED_PAYLOAD_MANIFEST");
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR must be set by Cargo"));
    let dest = out_dir.join("embedded_sibling_payload.json");

    if let Ok(manifest_path) = env::var("SIGMATH_EXPECTED_PAYLOAD_MANIFEST") {
        let trimmed = manifest_path.trim();
        if !trimmed.is_empty() {
            println!("cargo:rerun-if-changed={trimmed}");
            let content = fs::read_to_string(trimmed).unwrap_or_else(|e| {
                panic!("Failed to read SIGMATH_EXPECTED_PAYLOAD_MANIFEST '{trimmed}': {e}")
            });
            assert!(
                !content.trim().is_empty(),
                "SIGMATH_EXPECTED_PAYLOAD_MANIFEST '{trimmed}' is empty"
            );
            fs::write(&dest, content).expect("write embedded_sibling_payload.json");
            return;
        }
    }

    fs::write(&dest, "null\n").expect("write default embedded_sibling_payload.json");
}

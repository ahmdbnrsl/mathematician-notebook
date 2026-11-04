//! Task-local replay guard, not authentication against a same-user attacker.
use serde::{Deserialize, Serialize};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    path::Path,
};

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Approval {
    version: u32,
    proposal: String,
    decision: String,
    fixture: String,
    lean: String,
    mathlib: String,
    manifest: String,
    memory: u64,
    cpu_ticks: i64,
    wall_ms: u64,
    processes: u32,
    stream_bytes: usize,
    capacity_each: u64,
    attempts: u32,
}
fn expected() -> Approval {
    Approval {
        version: 1,
        proposal: "D-03B-CPU-001".into(),
        decision: "Owner: Approve D-03B-CPU-001; 2026-11-05".into(),
        fixture: "39b6ad78052da6f6d1c03ad54506c91a82596465dde4e4bfecdf51b084d75f36".into(),
        lean: "ec7a472d1c12a09b0c0c718f7427c2be527b3f5f07810fdbe076c2507c7a91ea".into(),
        mathlib: "56a005855ea17e0b0958f73ec801ae140b0a1679".into(),
        manifest: "fa33544bb5fd4415ceecdc493b8ecea1a1c9131a5633876843781fe9206e3df2".into(),
        memory: 5_368_709_120,
        cpu_ticks: 300_000_000,
        wall_ms: 60_000,
        processes: 3,
        stream_bytes: 65536,
        capacity_each: 7_516_192_768,
        attempts: 1,
    }
}
// Neither Clone nor a public constructor: one consumption grants one private start.
pub(super) struct Permit {
    _private: (),
}

pub(super) fn consume() -> io::Result<Permit> {
    consume_at(&Path::new(env!("CARGO_MANIFEST_DIR")).join("target/mathlib-managed/d-03b-cpu-001"))
}
fn consume_at(root: &Path) -> io::Result<Permit> {
    let mut bytes = Vec::new();
    File::open(root.join("approval.json"))?
        .take(4097)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 4096 {
        return Err(io::Error::other("approval too large"));
    }
    let receipt: Approval = serde_json::from_slice(&bytes).map_err(io::Error::other)?;
    if receipt != expected() {
        return Err(io::Error::other("approval mismatch"));
    }
    let mut consumed = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(root.join("consumed.json"))?;
    // Any write/sync failure leaves the marker and fails closed; never delete it.
    consumed.write_all(&bytes)?;
    consumed.sync_all()?;
    Ok(Permit { _private: () })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn root() -> std::path::PathBuf {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).unwrap();
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target/approval-tests")
            .join(format!("{random:02x?}"));
        std::fs::create_dir_all(&root).unwrap();
        root
    }
    #[test]
    fn invalid_approvals_never_reach_launch() {
        let root = root();
        let mut launches = 0;
        let mut attempt = || {
            if consume_at(&root).is_ok() {
                launches += 1;
            }
        };
        attempt();
        let good = serde_json::to_string(&expected()).unwrap();
        for bad in [
            "{".into(),
            format!("{good} trailing"),
            good.replace("300000000", "300000001"),
            good.replace("D-03B-CPU-001", "other"),
            good.replace("\"version\":1", "\"version\":1,\"version\":1"),
            good.replace("\"version\":1", "\"version\":1,\"unknown\":true"),
            "x".repeat(4097),
        ] {
            std::fs::write(root.join("approval.json"), bad).unwrap();
            attempt();
        }
        assert_eq!(launches, 0);
        assert!(!root.join("consumed.json").exists());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn all_receipt_fields_and_closed_cpu_policy_are_checked() {
        use super::super::{CpuPolicy, MemoryPolicy, Scenario, WallPolicy};
        let root = root();
        let good = serde_json::to_value(expected()).unwrap();
        for key in good.as_object().unwrap().keys() {
            let mut bad = good.clone();
            bad.as_object_mut().unwrap().remove(key);
            std::fs::write(
                root.join("approval.json"),
                serde_json::to_vec(&bad).unwrap(),
            )
            .unwrap();
            assert!(consume_at(&root).is_err(), "missing {key}");
            let mut bad = good.clone();
            bad[key] = match &good[key] {
                serde_json::Value::String(_) => serde_json::json!("mismatch"),
                _ => serde_json::json!(0),
            };
            std::fs::write(
                root.join("approval.json"),
                serde_json::to_vec(&bad).unwrap(),
            )
            .unwrap();
            assert!(consume_at(&root).is_err(), "mismatched {key}");
        }
        std::fs::write(
            root.join("approval.json"),
            serde_json::to_vec(&good).unwrap(),
        )
        .unwrap();
        let policy = CpuPolicy::Approved(consume_at(&root).unwrap());
        assert_eq!(
            policy.ticks(
                Scenario::MathlibImport,
                MemoryPolicy::MathlibProbe5120,
                WallPolicy::MathlibProbe60
            ),
            Some(300_000_000)
        );
        for scenario in [
            Scenario::Emit,
            Scenario::Cpu,
            Scenario::MathlibImport,
            Scenario::Lean(crate::lean_spike::Fixture::Identity),
        ] {
            assert_eq!(
                CpuPolicy::Normal.ticks(scenario, MemoryPolicy::Normal, WallPolicy::Normal),
                Some(20_000_000)
            );
            assert_eq!(
                policy.ticks(scenario, MemoryPolicy::Normal, WallPolicy::Normal),
                None
            );
        }
        assert_eq!(
            policy.ticks(
                Scenario::Emit,
                MemoryPolicy::MathlibProbe5120,
                WallPolicy::MathlibProbe60
            ),
            None
        );
        assert_eq!(
            policy.ticks(
                Scenario::MathlibImport,
                MemoryPolicy::MathlibProbe5120,
                WallPolicy::Normal
            ),
            None
        );
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn concurrent_and_later_replay_allow_only_one_launch() {
        let root = root();
        std::fs::write(
            root.join("approval.json"),
            serde_json::to_vec(&expected()).unwrap(),
        )
        .unwrap();
        let workers: Vec<_> = (0..8)
            .map(|_| {
                let root = root.clone();
                std::thread::spawn(move || consume_at(&root).is_ok())
            })
            .collect();
        assert_eq!(
            workers
                .into_iter()
                .map(|w| usize::from(w.join().unwrap()))
                .sum::<usize>(),
            1
        );
        assert!(consume_at(&root).is_err());
        // Even an incomplete marker from a crash must block replay.
        std::fs::write(root.join("consumed.json"), b"").unwrap();
        assert!(consume_at(&root).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}

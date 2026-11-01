//! Trusted fixed fixture. No arbitrary command, environment or source API.
use crate::subprocess::{LaunchSpec, Outcome, Reason};
use serde::Deserialize;
use std::{io, path::PathBuf};

#[derive(Clone, Copy, Debug)]
pub enum Fixture {
    Identity,
    Math,
    Sleep,
    Cooperative,
    Malformed,
    Flood,
    Failure,
    Tree,
    RootExit,
}
impl Fixture {
    pub(crate) fn argument(self) -> &'static str {
        match self {
            Self::Identity => "identity",
            Self::Math => "math",
            Self::Sleep => "sleep",
            Self::Cooperative => "cooperative",
            Self::Malformed => "malformed",
            Self::Flood => "flood",
            Self::Failure => "failure",
            Self::Tree => "tree",
            Self::RootExit => "root-exit",
        }
    }
}
pub(crate) fn launch(fixture: Fixture) -> io::Result<LaunchSpec> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let managed = root.join("target/python-managed").canonicalize()?;
    let installation = managed
        .join("cpython-3.13.18-windows-x86_64-none")
        .canonicalize()?;
    if !installation.starts_with(&managed) {
        return Err(io::Error::other("installation outside managed directory"));
    }
    let executable = installation.join("python.exe").canonicalize()?;
    if !executable.starts_with(&installation) {
        return Err(io::Error::other("interpreter outside installation"));
    }
    for required in [
        "python313.dll",
        "python3.dll",
        "vcruntime140.dll",
        "vcruntime140_1.dll",
        "Lib/encodings/__init__.py",
        "BUILD",
    ] {
        let file = installation.join(required).canonicalize()?;
        if !file.starts_with(&installation) || !file.is_file() {
            return Err(io::Error::other("invalid runtime file"));
        }
    }
    if std::fs::read_to_string(installation.join("BUILD"))?.trim() != "20261026" {
        return Err(io::Error::other("build identity"));
    }
    let bytes = std::fs::read(&executable)?;
    let offset = bytes
        .get(0x3c..0x40)
        .map(|s| u32::from_le_bytes(s.try_into().unwrap()) as usize)
        .ok_or_else(|| io::Error::other("invalid PE"))?;
    if bytes.get(..2) != Some(b"MZ") || bytes.get(offset..offset + 6) != Some(b"PE\0\0\x64\x86") {
        return Err(io::Error::other("interpreter must be Windows x64"));
    }
    let cwd = root.join("tests/fixtures/python").canonicalize()?;
    let script = cwd.join("worker.py").canonicalize()?;
    if !script.starts_with(&cwd) {
        return Err(io::Error::other("fixture outside directory"));
    }
    Ok(LaunchSpec {
        executable,
        cwd,
        arguments: vec![
            "-I".into(),
            "-S".into(),
            "-B".into(),
            "-u".into(),
            script
                .to_str()
                .ok_or_else(|| io::Error::other("fixture path encoding"))?
                .into(),
            fixture.argument().into(),
        ],
    })
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Ready {
    version: u32,
    event: String,
    implementation: String,
    python: String,
    bits: u32,
    pid: u32,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scalar {
    version: u32,
    event: String,
    #[serde(rename = "type")]
    kind: String,
    value: i64,
}
pub fn result(outcome: &Outcome, identity_only: bool) -> Result<Option<i64>, &'static str> {
    if outcome.reason != Reason::Exited
        || outcome.exit_code != Some(0)
        || !outcome.cleanup_confirmed
        || !outcome.pipes_closed
    {
        return Err("execution failed");
    }
    parse(&outcome.stdout, identity_only)
}
fn parse(bytes: &[u8], identity_only: bool) -> Result<Option<i64>, &'static str> {
    if bytes.len() > 65536 || !bytes.ends_with(b"\n") {
        return Err("incomplete output");
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "invalid UTF-8")?;
    let lines: Vec<_> = text.strip_suffix('\n').unwrap().split('\n').collect();
    if lines.len() != if identity_only { 1 } else { 2 } {
        return Err("event count");
    }
    if lines.iter().any(|line| line.len() > 4096) {
        return Err("record too large");
    }
    let r: Ready = serde_json::from_str(lines[0]).map_err(|_| "invalid ready")?;
    if r.version != 1
        || r.event != "ready"
        || r.implementation != "cpython"
        || r.python != "3.13.18"
        || r.bits != 64
        || r.pid == 0
    {
        return Err("identity");
    }
    if identity_only {
        return Ok(None);
    }
    let r: Scalar = serde_json::from_str(lines[1]).map_err(|_| "invalid result")?;
    if r.version != 1 || r.event != "result" || r.kind != "scalar.int" || r.value != 385 {
        return Err("result");
    }
    Ok(Some(r.value))
}

#[cfg(test)]
mod tests {
    use super::*;
    const READY: &str = "{\"version\":1,\"event\":\"ready\",\"implementation\":\"cpython\",\"python\":\"3.13.18\",\"bits\":64,\"pid\":1}\n";
    const RESULT: &str =
        "{\"version\":1,\"event\":\"result\",\"type\":\"scalar.int\",\"value\":385}\n";
    #[test]
    fn strict_protocol() {
        let valid = format!("{READY}{RESULT}");
        assert_eq!(parse(valid.as_bytes(), false), Ok(Some(385)));
        for invalid in [
            String::new(),
            READY.into(),
            RESULT.into(),
            format!("{RESULT}{READY}"),
            format!("{valid}{RESULT}"),
            format!("{valid}\n"),
            valid.trim_end().into(),
            valid.replace("385", "385.0"),
            valid.replace("385", "true"),
            valid.replace("385", "9223372036854775808"),
            valid.replace("385", "384"),
            valid.replace("385", "null"),
            valid.replace("\"version\":1", "\"version\":2"),
            valid.replace("\"value\":385", "\"value\":385,\"value\":385"),
            valid.replace("\"value\":385", "\"value\":385,\"extra\":null"),
            format!("{READY}{}\n", " ".repeat(4097)),
        ] {
            assert!(parse(invalid.as_bytes(), false).is_err());
        }
        assert!(parse(b"\xff\n", false).is_err());
    }
}

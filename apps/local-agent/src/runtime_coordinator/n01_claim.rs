//! Fixed Windows N01 ledger. The independent owner's decision stays outside this machine.
use super::identity::{self, Verified, digest, plain, read, refused};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, Write},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, *},
    Storage::FileSystem::*,
    System::{SystemInformation::*, Threading::*},
    UI::Shell::{CSIDL_LOCAL_APPDATA, SHGetFolderPathW},
};

const LIMIT: usize = 4096;
const CLAIM: &str = "N01.launch-claim";
const BINDING: &str = "N01.probe-binding";
const SUMMARY: &str = "N01.outcome";
pub(super) const OBSERVER: &str =
    "target/host02c/observer/x86_64-pc-windows-msvc/release/spike-n01-observer.exe";
const PROFILE: &str = "windows-x64/release/runtime-ipc-spike+n01-observer;memory=134217728,cpu_ticks=20000000,wall_ms=5000,processes=3,stream=65536,ready_ms=2000,frame=4096,control=16384,records=32,depth=8;observer_ms=15000,grace_ms=3000,stdout=1048576,stderr=65536";
pub(super) fn root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}
fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn absent(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(_) => Err(refused()),
    }
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pins {
    revision: String,
    manifest: String,
    worker: String,
    probe: String,
    observer: String,
    observer_record: String,
    ledger: String,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    version: u32,
    decision: String,
    issued_utc: String,
    row: String,
    attempts: u32,
    profile: String,
    pins: Pins,
}
#[derive(Serialize)]
struct Claim<'a> {
    version: u32,
    grant_sha256: String,
    grant: &'a Grant,
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Binding {
    claim_sha256: String,
    pid: u32,
    creation_time: u64,
}

pub(super) fn creation_time(process: HANDLE) -> io::Result<u64> {
    let (mut created, mut exited, mut kernel, mut user) = Default::default();
    // SAFETY: live process handle and four distinct writable FILETIMEs.
    check(unsafe { GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) })?;
    Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
}

// Restrict every allow ACE to this user, SYSTEM or Administrators; reject unknown ACE forms.
// Hash the actual descriptor as part of the owner's reviewed directory identity.
fn private_descriptor(file: &File) -> io::Result<String> {
    unsafe {
        let (mut owner, mut acl, mut descriptor) = (null_mut(), null_mut(), null_mut());
        let code = GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut acl,
            null_mut(),
            &mut descriptor,
        );
        if code != 0 {
            return Err(io::Error::from_raw_os_error(code as i32));
        }
        struct Descriptor(HLOCAL);
        impl Drop for Descriptor {
            fn drop(&mut self) {
                unsafe {
                    LocalFree(self.0);
                }
            }
        }
        let _allocation = Descriptor(descriptor);
        if acl.is_null() || owner.is_null() || (*acl).AceCount == 0 {
            return Err(refused());
        }
        let mut user = [0usize; 128];
        let mut used = 0;
        let mut token = null_mut();
        check(OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_QUERY,
            &mut token,
        ))?;
        use std::os::windows::io::{FromRawHandle, OwnedHandle};
        let token = OwnedHandle::from_raw_handle(token);
        check(GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            user.as_mut_ptr().cast(),
            size_of_val(&user) as u32,
            &mut used,
        ))?;
        let current = (*(user.as_ptr().cast::<TOKEN_USER>())).User.Sid;
        if EqualSid(owner, current) == 0 {
            return Err(refused());
        }
        for i in 0..(*acl).AceCount {
            let mut ace = null_mut();
            check(GetAce(acl, u32::from(i), &mut ace))?;
            let entry = ace.cast::<ACCESS_ALLOWED_ACE>();
            if (*entry).Header.AceType != 0 {
                return Err(refused());
            }
            let sid = (&raw mut (*entry).SidStart).cast();
            if EqualSid(sid, current) == 0
                && IsWellKnownSid(sid, WinLocalSystemSid) == 0
                && IsWellKnownSid(sid, WinBuiltinAdministratorsSid) == 0
            {
                return Err(refused());
            }
        }
        digest(std::slice::from_raw_parts(
            descriptor.cast(),
            GetSecurityDescriptorLength(descriptor) as usize,
        ))
    }
}

fn ledger() -> io::Result<(PathBuf, String)> {
    let mut buf = [0u16; 260];
    // No create flag; an absent, redirected or unsupported ledger fails closed.
    if unsafe {
        SHGetFolderPathW(
            null_mut(),
            CSIDL_LOCAL_APPDATA as i32,
            null_mut(),
            0,
            buf.as_mut_ptr(),
        )
    } != 0
    {
        return Err(refused());
    }
    let n = buf.iter().position(|v| *v == 0).ok_or_else(refused)?;
    let dir = PathBuf::from(OsString::from_wide(&buf[..n]))
        .join("MathematicalResearchNotebook/experiments/HOST-02C");
    plain(&dir)?;
    let volume = dir.ancestors().last().ok_or_else(refused)?;
    let wide: Vec<_> = volume.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe { GetDriveTypeW(wide.as_ptr()) } != 3 {
        return Err(refused());
    }
    let handle = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(&dir)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let mut name = [0u16; 16];
    let mut machine = [0u16; 256];
    let mut len = machine.len() as u32;
    unsafe {
        check(GetVolumeInformationByHandleW(
            handle.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            null_mut(),
            null_mut(),
            name.as_mut_ptr(),
            name.len() as u32,
        ))?;
        check(GetFileInformationByHandle(
            handle.as_raw_handle(),
            &mut info,
        ))?;
        check(GetComputerNameExW(
            ComputerNamePhysicalDnsHostname,
            machine.as_mut_ptr(),
            &mut len,
        ))?;
    }
    if !name.starts_with(&[78, 84, 70, 83, 0]) || !handle.metadata()?.is_dir() {
        return Err(refused());
    }
    let id = digest(&serde_json::to_vec(&(
        String::from_utf16_lossy(&machine[..len as usize]),
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
        private_descriptor(&handle)?,
    ))?)?;
    Ok((dir, id))
}

fn exclusive(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if bytes.is_empty() || bytes.len() > LIMIT {
        return Err(refused());
    }
    exclusive_bounded(path, bytes, LIMIT)
}
fn exclusive_bounded(path: &Path, bytes: &[u8], limit: usize) -> io::Result<()> {
    persist(path, bytes, limit, File::sync_all)
}
fn persist(
    path: &Path,
    bytes: &[u8],
    limit: usize,
    flush: impl FnOnce(&File) -> io::Result<()>,
) -> io::Result<()> {
    if bytes.len() > limit {
        return Err(refused());
    }
    let mut f = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .share_mode(0)
        .custom_flags(FILE_FLAG_WRITE_THROUGH)
        .open(path)?;
    // Creation spends the row even if any later operation fails.
    f.write_all(bytes)?;
    flush(&f)?;
    f.rewind()?;
    let mut actual = Vec::new();
    f.take(limit as u64 + 1).read_to_end(&mut actual)?;
    if actual != bytes {
        return Err(refused());
    }
    Ok(())
}

pub(super) struct Ledger {
    dir: PathBuf,
    bytes: Vec<u8>,
    pub hash: String,
}
fn valid_date(s: &str) -> bool {
    let mask = b"0000-00-00T00:00:00Z";
    if s.len() != mask.len()
        || !s.bytes().zip(mask).all(|(c, m)| {
            if *m == b'0' {
                c.is_ascii_digit()
            } else {
                c == *m
            }
        })
    {
        return false;
    }
    let number = |start: usize, end: usize| s[start..end].parse::<u32>().unwrap_or(0);
    let year = number(0, 4);
    let days = match number(5, 7) {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)) => {
            29
        }
        2 => 28,
        _ => 0,
    };
    year > 0
        && (1..=days).contains(&number(8, 10))
        && number(11, 13) < 24
        && number(14, 16) < 60
        && number(17, 19) < 60
}
impl Ledger {
    pub fn load(v: &Verified) -> io::Result<Self> {
        let (dir, id) = ledger()?;
        let path = dir.join("N01.grant");
        plain(&path)?;
        private_descriptor(&File::open(&path)?)?;
        let grant_bytes = read(&path, LIMIT)?;
        let record = read(&root().join("target/host02c/observer-build.json"), 32768)?;
        let build: identity::Manifest = serde_json::from_slice(&record)?;
        let sources = identity::SOURCES.iter().copied().chain([
            "src/subprocess/n01_observer.rs",
            "src/bin/spike-n01-observer.rs",
        ]);
        if build.version != 1
            || build.revision != v.revision
            || build.worker != "host-02c-n01-observer-v1"
            || build.target != "x86_64-pc-windows-msvc"
            || build.profile != "release"
            || build.features != "n01-observer"
            || build.sources.len() != identity::SOURCES.len() + 2
            || build.artifacts.len() != 1
        {
            return Err(refused());
        }
        for (entry, path) in build.sources.iter().zip(sources) {
            identity::verify_entry(root(), entry, path, false)?
        }
        identity::verify_entry(root(), &build.artifacts[0], OBSERVER, true)?;
        let expected = Pins {
            revision: v.revision.clone(),
            manifest: v.manifest_hash.clone(),
            worker: v.worker_hash.clone(),
            probe: v.probe_hash.clone(),
            observer: build.artifacts[0].sha256.clone(),
            observer_record: digest(&record)?,
            ledger: id,
        };
        Self::from_grant(dir, &grant_bytes, expected)
    }
    fn from_grant(dir: PathBuf, grant_bytes: &[u8], expected: Pins) -> io::Result<Self> {
        let g: Grant = serde_json::from_slice(grant_bytes)?;
        if g.version != 1
            || g.attempts != 1
            || g.row != "D-H02C-N01"
            || g.decision != "owner-approved-one-attempt"
            || g.profile != PROFILE
            || !valid_date(&g.issued_utc)
            || g.pins != expected
        {
            return Err(refused());
        }
        let bytes = serde_json::to_vec(&Claim {
            version: 1,
            grant_sha256: digest(grant_bytes)?,
            grant: &g,
        })?;
        Ok(Self {
            dir,
            hash: digest(&bytes)?,
            bytes,
        })
    }
    pub fn claim(&self, v: &Verified) -> io::Result<()> {
        let approvals = root().join("target/host02c/approvals");
        identity::check_receipt(&approvals, v.row, &v.manifest_hash)?;
        absent(&approvals.join("N01.consumed"))?;
        self.spend()
    }
    fn spend(&self) -> io::Result<()> {
        absent(&self.dir.join("N01.stdout"))?;
        absent(&self.dir.join("N01.stderr"))?;
        absent(&self.dir.join(BINDING))?;
        absent(&self.dir.join(SUMMARY))?;
        exclusive(&self.dir.join(CLAIM), &self.bytes)
    }
    fn binding(&self, pid: u32, time: u64) -> Binding {
        Binding {
            pid,
            creation_time: time,
            claim_sha256: self.hash.clone(),
        }
    }
    pub fn bind(&self, pid: u32, time: u64) -> io::Result<()> {
        exclusive(
            &self.dir.join(BINDING),
            &serde_json::to_vec(&self.binding(pid, time))?,
        )
    }
    fn verify(&self, pid: u32, time: u64) -> io::Result<()> {
        absent(&self.dir.join(SUMMARY))?;
        if read(&self.dir.join(CLAIM), LIMIT)? != self.bytes
            || serde_json::from_slice::<Binding>(&read(&self.dir.join(BINDING), LIMIT)?)?
                != self.binding(pid, time)
        {
            return Err(refused());
        }
        Ok(())
    }
    pub fn record(&self, summary: &impl Serialize) -> io::Result<()> {
        exclusive(&self.dir.join(SUMMARY), &serde_json::to_vec(summary)?)
    }
    pub fn capture(&self, out: &[u8], err: &[u8]) -> io::Result<()> {
        exclusive_bounded(&self.dir.join("N01.stdout"), out, 1 << 20)?;
        exclusive_bounded(&self.dir.join("N01.stderr"), err, 1 << 16)
    }
}
pub(super) fn check_probe(v: &Verified) -> io::Result<()> {
    Ledger::load(v)?.verify(
        std::process::id(),
        creation_time(unsafe { GetCurrentProcess() })?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let p = root()
                .join("target")
                .join(format!("synthetic-n01-{:016x}", getrandom::u64().unwrap()));
            fs::create_dir(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            for e in fs::read_dir(&self.0).unwrap() {
                fs::remove_file(e.unwrap().path()).unwrap()
            }
            fs::remove_dir(&self.0).unwrap();
        }
    }
    fn pins() -> Pins {
        Pins {
            revision: "a".repeat(40),
            manifest: "a".repeat(64),
            worker: "b".repeat(64),
            probe: "c".repeat(64),
            observer: "d".repeat(64),
            observer_record: "e".repeat(64),
            ledger: "f".repeat(64),
        }
    }
    fn grant() -> Grant {
        Grant {
            version: 1,
            row: "D-H02C-N01".into(),
            decision: "owner-approved-one-attempt".into(),
            issued_utc: "2026-11-18T01:02:03Z".into(),
            pins: pins(),
            attempts: 1,
            profile: PROFILE.into(),
        }
    }
    fn fixture(t: &Temp) -> Ledger {
        Ledger::from_grant(t.0.clone(), &serde_json::to_vec(&grant()).unwrap(), pins()).unwrap()
    }
    #[test]
    fn grant_rejects_duplicates_drift_and_invalid_dates() {
        let t = Temp::new();
        let raw = serde_json::to_string(&grant()).unwrap();
        for bad in [
            raw.replacen('{', r#"{"attempts":1,"#, 1),
            raw.replace("\"attempts\":1", "\"attempts\":2"),
            raw.replace(&"e".repeat(64), &"a".repeat(64)),
            raw.replace("11-18", "02-31"),
            raw.replace("D-H02C-N01", "D-H02C-N02"),
            raw.replace("wall_ms=5000", "wall_ms=5001"),
        ] {
            assert!(Ledger::from_grant(t.0.clone(), bad.as_bytes(), pins()).is_err());
        }
    }
    #[test]
    fn exclusive_claim_has_one_concurrent_winner() {
        let t = Temp::new();
        let l = fixture(&t);
        let b = std::sync::Barrier::new(2);
        std::thread::scope(|s| {
            let a = s.spawn(|| {
                b.wait();
                l.spend().is_ok()
            });
            b.wait();
            let other = l.spend().is_ok();
            assert_ne!(a.join().unwrap(), other)
        });
        assert!(fixture(&t).spend().is_err());
    }
    #[test]
    fn partial_claim_and_flush_failure_spend_the_row() {
        for fail_flush in [false, true] {
            let t = Temp::new();
            let l = fixture(&t);
            if fail_flush {
                assert!(persist(&t.0.join(CLAIM), &l.bytes, LIMIT, |_| Err(refused())).is_err())
            } else {
                File::create_new(t.0.join(CLAIM)).unwrap();
            }
            assert!(fixture(&t).spend().is_err());
            assert!(l.verify(7, 11).is_err());
        }
    }
    #[test]
    fn suspended_binding_is_exact_and_completion_cannot_refund() {
        let t = Temp::new();
        let l = fixture(&t);
        l.spend().unwrap();
        assert!(l.verify(7, 11).is_err());
        l.bind(7, 11).unwrap();
        l.verify(7, 11).unwrap();
        assert!(l.verify(8, 11).is_err());
        assert!(l.verify(7, 12).is_err());
        assert!(l.bind(8, 12).is_err());
        l.record(&"synthetic").unwrap();
        assert!(l.verify(7, 11).is_err());
        assert!(l.record(&"late").is_err());
        assert!(fixture(&t).spend().is_err());
    }
    #[test]
    fn leftover_binding_outcome_or_capture_blocks_admission_without_claim() {
        for name in [BINDING, SUMMARY, "N01.stdout", "N01.stderr"] {
            let t = Temp::new();
            File::create_new(t.0.join(name)).unwrap();
            assert!(fixture(&t).spend().is_err())
        }
        let t = Temp::new();
        let mut l = fixture(&t);
        l.dir = t.0.join("missing-ledger");
        assert!(l.spend().is_err());
        assert!(!l.dir.exists());
    }
}

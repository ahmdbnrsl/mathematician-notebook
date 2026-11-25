use crate::{
    paths,
    python_spike::{MAX_SOURCE, check_path, hex},
};
use std::{
    fs,
    io::{self, Write},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt},
    path::PathBuf,
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::{
        Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1},
        SECURITY_ATTRIBUTES,
    },
    Storage::FileSystem::{
        CreateDirectoryW, FILE_FLAG_DELETE_ON_CLOSE, FILE_SHARE_DELETE, FILE_SHARE_READ,
    },
};
pub(crate) fn root(name: &str) -> io::Result<PathBuf> {
    Ok(paths::work_parent()?.join(format!("review-{name}")))
}
pub struct Stage(String, PathBuf, Option<fs::File>);
impl Stage {
    pub fn new(bytes: &[u8]) -> io::Result<Self> {
        if bytes.len() > MAX_SOURCE {
            return Err(io::Error::other("oversize source"));
        }
        let mut id = [0; 16];
        getrandom::fill(&mut id).map_err(io::Error::other)?;
        let name = format!("{}.py", hex(&id));
        let parent = paths::ensure_work_parent()?;
        check_path(&parent)?;
        let dir = parent.join(format!("review-{name}"));
        let path: Vec<_> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
        let sddl: Vec<_> = "D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)"
            .encode_utf16()
            .chain(Some(0))
            .collect();
        unsafe {
            let mut sd = std::ptr::null_mut();
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                std::ptr::null_mut(),
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            let attr = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: sd,
                bInheritHandle: 0,
            };
            let ok = CreateDirectoryW(path.as_ptr(), &attr);
            let err = io::Error::last_os_error();
            LocalFree(sd);
            if ok == 0 {
                return Err(err);
            }
        }
        let mut stage = Self(name, dir.clone(), None);
        let path = dir.join("source.py");
        // Delete reviewed bytes even when the host dies during review or execution.
        stage.2 = Some(
            fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .read(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
                .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
                .open(path)?,
        );
        stage.2.as_mut().unwrap().write_all(bytes)?;
        Ok(stage)
    }
    pub(crate) fn name(&self) -> &str {
        &self.0
    }
    pub fn clean(mut self) -> io::Result<()> {
        drop(self.2.take());
        let dir = std::mem::take(&mut self.1);
        self.0.clear();
        fs::remove_dir_all(dir)
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        drop(self.2.take());
        if !self.1.as_os_str().is_empty() {
            let _ = fs::remove_dir_all(&self.1);
        }
    }
}

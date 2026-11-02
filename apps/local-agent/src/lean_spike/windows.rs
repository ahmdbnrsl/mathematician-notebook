//! Platform-local discovery and streaming SHA-256 using Windows CNG. No shell.
use super::FileIdentity;
use std::{
    fs::File,
    io::{self, Read},
    path::{Path, PathBuf},
    ptr::{null, null_mut},
};
use windows_sys::Win32::Security::Cryptography::*;
fn check(status: i32) -> io::Result<()> {
    if status < 0 {
        Err(io::Error::other("CNG hashing failed"))
    } else {
        Ok(())
    }
}
struct Algorithm(BCRYPT_ALG_HANDLE);
impl Drop for Algorithm {
    fn drop(&mut self) {
        unsafe {
            BCryptCloseAlgorithmProvider(self.0, 0);
        }
    }
}
struct Hash(BCRYPT_HASH_HANDLE);
impl Drop for Hash {
    fn drop(&mut self) {
        unsafe {
            BCryptDestroyHash(self.0);
        }
    }
}
pub(super) fn digest(mut reader: impl Read) -> io::Result<String> {
    // SAFETY: handles have one owner; CNG allocates its hash object, and all
    // buffers remain alive through synchronous calls. Hash drops before provider.
    unsafe {
        let mut provider = null_mut();
        check(BCryptOpenAlgorithmProvider(
            &mut provider,
            BCRYPT_SHA256_ALGORITHM,
            null(),
            0,
        ))?;
        let provider = Algorithm(provider);
        let mut hash = null_mut();
        check(BCryptCreateHash(
            provider.0,
            &mut hash,
            null_mut(),
            0,
            null(),
            0,
            0,
        ))?;
        let hash = Hash(hash);
        let mut buffer = [0u8; 65536];
        loop {
            let len = reader.read(&mut buffer)?;
            if len == 0 {
                break;
            }
            check(BCryptHashData(hash.0, buffer.as_ptr(), len as u32, 0))?;
        }
        let mut bytes = [0u8; 32];
        check(BCryptFinishHash(hash.0, bytes.as_mut_ptr(), 32, 0))?;
        Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
    }
}
pub(super) fn toolchain() -> io::Result<PathBuf> {
    let profile =
        std::env::var_os("USERPROFILE").ok_or_else(|| io::Error::other("profile missing"))?;
    let managed = PathBuf::from(profile)
        .join(".elan/toolchains")
        .canonicalize()?;
    let root = managed.join("leanprover--lean4---v4.35.0").canonicalize()?;
    if !root.starts_with(&managed) {
        return Err(io::Error::other("toolchain containment"));
    }
    Ok(root)
}
pub(super) fn verify_file(root: &Path, identity: &FileIdentity) -> io::Result<PathBuf> {
    let file = root.join(&identity.path).canonicalize()?;
    if !file.starts_with(root) {
        return Err(io::Error::other("file containment"));
    }
    let input = File::open(&file)?;
    if input.metadata()?.len() != identity.size || digest(input)? != identity.sha256 {
        return Err(io::Error::other("file fingerprint mismatch"));
    }
    Ok(file)
}
pub(super) fn verify_pe(file: &Path) -> io::Result<()> {
    use std::io::{Seek, SeekFrom};
    let mut file = File::open(file)?;
    let mut header = [0u8; 64];
    file.read_exact(&mut header)?;
    if &header[..2] != b"MZ" {
        return Err(io::Error::other("invalid PE"));
    }
    file.seek(SeekFrom::Start(
        u32::from_le_bytes(header[60..64].try_into().unwrap()) as u64,
    ))?;
    let mut signature = [0u8; 6];
    file.read_exact(&mut signature)?;
    if signature != *b"PE\0\0\x64\x86" {
        return Err(io::Error::other("not Windows x64"));
    }
    Ok(())
}

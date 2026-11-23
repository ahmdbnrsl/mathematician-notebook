use std::io;

pub(crate) fn digest(bytes: &[u8]) -> io::Result<[u8; 32]> {
    use windows_sys::Win32::Security::Cryptography::{BCRYPT_SHA256_ALG_HANDLE, BCryptHash};
    let mut output = [0; 32];
    let len = u32::try_from(bytes.len()).map_err(|_| io::Error::other("asset too large"))?;
    // SAFETY: system SHA256 pseudo-handle needs no close; live bounded input/output.
    if unsafe {
        BCryptHash(
            BCRYPT_SHA256_ALG_HANDLE,
            std::ptr::null(),
            0,
            bytes.as_ptr(),
            len,
            output.as_mut_ptr(),
            32,
        )
    } < 0
    {
        return Err(io::Error::other("asset hash unavailable"));
    }
    Ok(output)
}

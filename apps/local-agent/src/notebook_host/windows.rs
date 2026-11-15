use std::{
    io,
    net::{Ipv4Addr, SocketAddrV4},
    os::windows::io::AsRawSocket,
};
use tokio::net::{TcpListener, TcpSocket};
use windows_sys::Win32::Networking::WinSock::*;

pub(super) fn bind(port: u16) -> io::Result<TcpListener> {
    let socket = TcpSocket::new_v4()?;
    let enabled: i32 = 1;
    let mut actual: i32 = 0;
    let mut len = 4;
    // SAFETY: borrowed live socket; synchronous option calls use valid i32 buffers.
    unsafe {
        if setsockopt(
            socket.as_raw_socket() as usize,
            SOL_SOCKET,
            SO_EXCLUSIVEADDRUSE,
            (&enabled as *const i32).cast(),
            4,
        ) != 0
            || getsockopt(
                socket.as_raw_socket() as usize,
                SOL_SOCKET,
                SO_EXCLUSIVEADDRUSE,
                (&mut actual as *mut i32).cast(),
                &mut len,
            ) != 0
            || len != 4
            || actual != 1
        {
            return Err(io::Error::other("exclusive binding unavailable"));
        }
    }
    socket.bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port).into())?;
    socket.listen(8)
}

pub(super) fn digest(bytes: &[u8]) -> io::Result<[u8; 32]> {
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

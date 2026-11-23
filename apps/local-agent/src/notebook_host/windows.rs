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

#[path = "../sha256.rs"]
mod sha256;
pub(super) use sha256::digest;

//! Fixed trusted fixture only. Compiled for review; native behavior needs approval.
use crate::codec::*;
use std::{
    fs::File,
    io::{self, Read, Write},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle},
    },
    time::Duration,
};
use windows_sys::Win32::{Foundation::*, System::Threading::*};

fn invalid() -> io::Error {
    io::Error::other("fixed worker protocol")
}
fn receive(reader: &mut impl Read, decoder: &mut Decoder) -> io::Result<Option<Message>> {
    loop {
        let mut byte = [0];
        if reader.read(&mut byte)? == 0 {
            decoder.finish().map_err(|_| invalid())?;
            return Ok(None);
        }
        if let Some(message) = decoder.consume_control(&byte).map_err(|_| invalid())?.1 {
            return Ok(Some(message));
        }
    }
}
fn frame(message: &Message) -> io::Result<Vec<u8>> {
    encode(message).map_err(|_| invalid())
}
fn idle() -> ! {
    loop {
        std::thread::sleep(Duration::from_millis(100));
    }
}
fn descendants(control: HANDLE, retain_control: bool) -> io::Result<()> {
    // Two copies of this exact image, fixed leaf mode, no caller path/command.
    // The inherited Job remains implicit; never pass a Job handle or break away.
    unsafe {
        let out = io::stdout().as_raw_handle();
        let err = io::stderr().as_raw_handle();
        let mut handles = vec![out, err];
        if retain_control {
            handles.push(control);
        }
        for h in &handles {
            if SetHandleInformation(*h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) == 0 {
                return Err(io::Error::last_os_error());
            }
        }
        let result = (|| {
            let mut size = 0;
            InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut size);
            let mut storage = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
            let list = storage.as_mut_ptr().cast();
            if InitializeProcThreadAttributeList(list, 1, 0, &mut size) == 0 {
                return Err(io::Error::last_os_error());
            }
            struct Attributes(LPPROC_THREAD_ATTRIBUTE_LIST);
            impl Drop for Attributes {
                fn drop(&mut self) {
                    unsafe {
                        DeleteProcThreadAttributeList(self.0);
                    }
                }
            }
            let _attributes = Attributes(list);
            if UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                handles.as_ptr().cast(),
                std::mem::size_of_val(handles.as_slice()),
                std::ptr::null_mut(),
                std::ptr::null(),
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            let exe = std::env::current_exe()?;
            let app: Vec<u16> = exe.as_os_str().encode_wide().chain(Some(0)).collect();
            let command = format!(
                "\"{}\" leaf {}",
                exe.display(),
                if retain_control { control as usize } else { 0 }
            );
            for _ in 0..2 {
                let mut command: Vec<u16> = command.encode_utf16().chain(Some(0)).collect();
                let mut startup: STARTUPINFOEXW = std::mem::zeroed();
                startup.StartupInfo.cb = std::mem::size_of_val(&startup) as u32;
                startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
                startup.StartupInfo.hStdOutput = out;
                startup.StartupInfo.hStdError = err;
                startup.lpAttributeList = list;
                let mut info: PROCESS_INFORMATION = std::mem::zeroed();
                if CreateProcessW(
                    app.as_ptr(),
                    command.as_mut_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    1,
                    EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW,
                    std::ptr::null(),
                    std::ptr::null(),
                    &startup.StartupInfo,
                    &mut info,
                ) == 0
                {
                    return Err(io::Error::last_os_error());
                }
                CloseHandle(info.hThread);
                CloseHandle(info.hProcess);
            }
            Ok(())
        })();
        for h in handles {
            SetHandleInformation(h, HANDLE_FLAG_INHERIT, 0);
        }
        result
    }
}
pub(crate) fn run() -> io::Result<()> {
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 3 {
        return Err(invalid());
    }
    let mode = args[1].as_str();
    let handle = args[2].parse::<usize>().map_err(|_| invalid())? as HANDLE;
    if mode == "leaf" {
        println!("leaf_ready {}", std::process::id());
        io::stdout().flush()?;
        // Keep the inherited control writer alive until Job termination.
        std::hint::black_box(handle);
        idle();
    }
    if !matches!(
        mode,
        "success"
            | "exception"
            | "no-ready"
            | "wait"
            | "malformed"
            | "partial"
            | "wrong-id"
            | "cancel-reader"
            | "tree-wait"
            | "crash"
            | "root-exit"
            | "stream-flood"
            | "control-flood"
    ) || handle.is_null()
        || handle == INVALID_HANDLE_VALUE
    {
        return Err(invalid());
    }
    if !std::env::vars_os().all(|(k, _)| k.eq_ignore_ascii_case("SystemRoot")) {
        return Err(invalid());
    }
    // Host transfers ownership of this dedicated inherited pipe endpoint.
    let mut control = unsafe { File::from_raw_handle(handle) };
    let mut input = io::stdin().lock();
    let mut decoder = Decoder::default();
    let init = receive(&mut input, &mut decoder)?.ok_or_else(invalid)?;
    if init.kind != Kind::Init || init.seq != 0 {
        return Err(invalid());
    }
    let Payload::Digests(digests) = init.payload.clone() else {
        return Err(invalid());
    };
    let ids = init.identity();
    if mode == "no-ready" {
        idle();
    }
    let ready = frame(&Message::new(
        &ids,
        0,
        Kind::Ready,
        Payload::Digests(digests),
    ))?;
    if mode == "success" {
        for byte in ready {
            control.write_all(&[byte])?;
        }
    } else {
        control.write_all(&ready)?;
    }
    let execute = receive(&mut input, &mut decoder)?.ok_or_else(invalid)?;
    if execute.identity() != ids || execute.seq != 1 {
        return Err(invalid());
    }
    if execute.kind == Kind::Cancel {
        return Ok(());
    }
    if execute.kind != Kind::Execute {
        return Err(invalid());
    }
    match mode {
        "wait" => idle(),
        "crash" => std::process::exit(17),
        "cancel-reader" => {
            if let Some(cancel) = receive(&mut input, &mut decoder)?
                && (cancel.identity() != ids || cancel.seq != 2 || cancel.kind != Kind::Cancel)
            {
                return Err(invalid());
            }
            return Ok(());
        }
        "tree-wait" | "root-exit" => {
            descendants(handle, mode == "root-exit")?;
            if mode == "tree-wait" {
                idle();
            }
        }
        "malformed" => {
            control.write_all(&[0, 0, 0, 1, b'{'])?;
            return Ok(());
        }
        "partial" => {
            control.write_all(&[0, 0, 0, 20, b'{'])?;
            return Ok(());
        }
        "stream-flood" => {
            let stderr = std::thread::spawn(|| io::stderr().write_all(&[b'e'; 65537]));
            let result = io::stdout().write_all(&[b'o'; 65537]);
            let _ = stderr.join();
            return result;
        }
        "control-flood" => {
            io::stdout().write_all(b"control_flood\n")?;
            io::stderr().write_all(b"control_flood\n")?;
            let record = frame(&Message::new(&ids, 0, Kind::Ready, init.payload.clone()))?;
            let bytes: Vec<u8> = record.iter().copied().cycle().take(20 * 1024).collect();
            control.write_all(&bytes)?;
            return Ok(());
        }
        "exception" => {
            control.write_all(&frame(&Message::new(
                &ids,
                1,
                Kind::Exception,
                Payload::Exception(Exception {
                    name: "FixtureError".into(),
                    message: "intentional fixture failure".into(),
                    traceback: String::new(),
                }),
            ))?)?;
            control.write_all(&frame(&Message::new(
                &ids,
                2,
                Kind::Complete,
                Payload::Complete(Complete {
                    outcome: Completion::Error,
                }),
            ))?)?;
            drop(control);
            std::process::exit(7);
        }
        _ => {}
    }
    let mut result_ids = ids.clone();
    if mode == "wrong-id" {
        result_ids.execution_id = if ids.execution_id == "0".repeat(32) {
            "1".repeat(32)
        } else {
            "0".repeat(32)
        };
    }
    let value: i64 = (1..=10).map(|n| n * n).sum();
    let mut result = frame(&Message::new(
        &result_ids,
        1,
        Kind::Result,
        Payload::Scalar(Scalar {
            r#type: "integer".into(),
            value: value.to_string(),
        }),
    ))?;
    result.extend(frame(&Message::new(
        &ids,
        2,
        Kind::Complete,
        Payload::Complete(Complete {
            outcome: Completion::Success,
        }),
    ))?);
    if mode == "success" {
        io::stdout().write_all(&result)?;
        io::stderr().write_all(&result)?;
    }
    control.write_all(&result)?;
    if mode == "root-exit" {
        // Observer explicitly closes stdin after retaining descendant handles.
        if receive(&mut input, &mut decoder)?.is_some() {
            return Err(invalid());
        }
    }
    Ok(())
}

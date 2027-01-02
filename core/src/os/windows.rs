//! Windows.

use super::{APP, Conn, chosen_shell, env_path, home, in_use};
use crate::rules;
use interprocess::local_socket::{GenericFilePath, ListenerOptions, Stream, prelude::*};
use interprocess::os::windows::local_socket::ListenerOptionsExt;
use interprocess::os::windows::security_descriptor::SecurityDescriptor;
use std::hash::{BuildHasher, RandomState};
use std::io::{self, Read, Write};
use std::os::windows::io::{AsHandle, AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::Arc;
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::{GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser};
use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject,
};
use windows_sys::Win32::System::Pipes::DisconnectNamedPipe;
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

pub fn default_data_dir() -> PathBuf {
    env_path("LOCALAPPDATA")
        .unwrap_or_else(|| PathBuf::from(home()).join("AppData\\Local"))
        .join(APP)
}

/// A pipe name that others cannot guess, so that none of them can have made
/// the pipe before us and be taken for the core.
pub fn default_socket() -> PathBuf {
    let name = pipe_token()
        .or_else(|_| user_sid())
        .unwrap_or_else(|_| "core".into());
    format!(r"\\.\pipe\{APP}-{name}").into()
}

/// Random text made once and kept in the user's data folder.
fn pipe_token() -> io::Result<String> {
    let valid = |t: &String| t.len() == 32 && t.bytes().all(|c| c.is_ascii_hexdigit());
    let dir = default_data_dir();
    std::fs::create_dir_all(&dir)?;
    let file = dir.join("pipe");
    if let Some(token) = std::fs::read_to_string(&file).ok().filter(valid) {
        return Ok(token);
    }
    // The standard library seeds its hashers from the system's random source.
    let random = || RandomState::new().hash_one(0u8);
    let temporary = dir.join(format!("pipe.{}", std::process::id()));
    std::fs::write(&temporary, format!("{:016x}{:016x}", random(), random()))?;
    // Fails if there is one already: another core's, made just now, counts.
    if std::fs::hard_link(&temporary, &file).is_ok()
        || std::fs::read_to_string(&file).is_ok_and(|t| valid(&t))
    {
        let _ = std::fs::remove_file(&temporary);
    } else {
        std::fs::rename(&temporary, &file)?;
    }
    std::fs::read_to_string(&file)
}

/// The security identifier of the user this process runs as.
fn user_sid() -> io::Result<String> {
    let mut token = null_mut();
    // SAFETY: the handle of this process is always valid; `token` receives one.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: opened just now, and owned by nothing else.
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    // Of u64 so that it is aligned for TOKEN_USER.
    let mut buffer = [0u64; 32];
    let (size, mut used) = (size_of_val(&buffer) as u32, 0);
    let into = buffer.as_mut_ptr().cast();
    // SAFETY: `into` is writable for the `size` bytes passed.
    if unsafe { GetTokenInformation(token.as_raw_handle(), TokenUser, into, size, &mut used) } == 0
    {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the call above put a TOKEN_USER at the start of the buffer.
    let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
    let mut text = null_mut();
    // SAFETY: the SID lies in `buffer`; `text` receives a string freed below.
    if unsafe { ConvertSidToStringSidW(user.User.Sid, &mut text) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a zero-ended string that the call above made.
    let sid = unsafe { widestring::U16CStr::from_ptr_str(text) }.to_string_lossy();
    // SAFETY: allocated by ConvertSidToStringSidW and freed once.
    unsafe { LocalFree(text.cast()) };
    Ok(sid)
}

/// The profile folder's access list already keeps other users out.
pub fn private_dir(dir: &Path, _tighten: bool) -> io::Result<()> {
    std::fs::create_dir_all(dir)
}

pub struct Listener(LocalSocketListener);

/// One end of a connection, shared by the reading and the writing thread.
struct Shared(Arc<Stream>);

impl Read for Shared {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        (&*self.0).read(buf)
    }
}

impl Write for Shared {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        (&*self.0).write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        (&*self.0).flush()
    }
}

impl Listener {
    /// Fails if the pipe exists: the library asks to be its first instance,
    /// and also refuses clients from other computers.
    pub fn bind(pipe: &Path, _is_default: bool) -> io::Result<Self> {
        let sid = user_sid()?;
        // Owned by this user, with one entry, inherited from nowhere: this user.
        let sddl = widestring::U16CString::from_str(format!("O:{sid}D:P(A;;GA;;;{sid})"))
            .map_err(io::Error::other)?;
        let name = pipe.as_os_str().to_fs_name::<GenericFilePath>()?;
        let listener = ListenerOptions::new()
            .name(name)
            .security_descriptor(SecurityDescriptor::deserialize(&sddl)?)
            .create_sync()
            .map_err(|e| match e.kind() {
                io::ErrorKind::PermissionDenied | io::ErrorKind::AddrInUse => in_use(),
                _ => e,
            })?;
        Ok(Self(listener))
    }

    pub fn accept(&self) -> io::Result<Conn> {
        let stream = Arc::new(self.0.accept()?);
        let closing = stream.clone();
        Ok(Conn {
            peer: None,
            read: Box::new(Shared(stream.clone())),
            write: Box::new(Shared(stream)),
            close: Box::new(move || {
                let Stream::NamedPipe(pipe) = &*closing;
                // SAFETY: `closing` keeps the handle open; the call only takes it.
                unsafe { DisconnectNamedPipe(pipe.as_handle().as_raw_handle()) };
            }),
        })
    }
}

/// The window starts the core in a new process group, where Ctrl+C is turned
/// off, and every shell would inherit that. Turns it back on.
/// The other end of `Listener`, for the hooks of an agent.
pub fn connect(pipe: &Path) -> io::Result<Stream> {
    Stream::connect(pipe.to_fs_name::<GenericFilePath>()?)
}

pub fn prepare_process() {
    // SAFETY: no handler is given; this only clears the "ignore Ctrl+C" flag.
    unsafe { SetConsoleCtrlHandler(None, 0) };
}

/// A shell and everything it starts, as a job object. Dropping it ends them,
/// and so does the end of the core.
pub struct ProcessTree(OwnedHandle);

impl ProcessTree {
    pub fn new(process: RawHandle) -> io::Result<Self> {
        // SAFETY: no security attributes and no name are both allowed.
        let job = unsafe { CreateJobObjectW(null(), null()) };
        if job.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: created just now, and owned by nothing else.
        let job = unsafe { OwnedHandle::from_raw_handle(job) };
        // SAFETY: all zeroes is a valid value of this plain C struct.
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the pointer and size describe `limits`, the type this class takes.
        let set = unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            )
        };
        // SAFETY: both handles are open; the caller's child owns `process`.
        if set == 0 || unsafe { AssignProcessToJobObject(job.as_raw_handle(), process) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(job))
    }

    pub fn kill(&self) {
        // SAFETY: the job handle is open; an empty job is not an error.
        unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
    }
}

/// A shell here cannot start a program with one: see `shell::takes_pipes`.
pub fn named_pipe(_path: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

pub fn open_pipe(_path: &Path) -> io::Result<std::fs::File> {
    Err(io::ErrorKind::Unsupported.into())
}

pub fn hostname() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_default()
}

/// `CORE_SHELL` (Git Bash, say), else PowerShell or cmd.
pub fn user_shell() -> String {
    chosen_shell().unwrap_or_else(|| {
        rules::windows_shell(
            |name| std::env::var(name).ok(),
            // Not `is_file`: a PowerShell from the Store is a special link.
            |path| std::fs::symlink_metadata(path).is_ok_and(|m| !m.is_dir()),
        )
    })
}

/// Windows cannot tell; shells report their folder themselves.
pub fn process_cwd(_pid: u32) -> Option<String> {
    None
}

//! Linux and macOS.

use super::{APP, Conn, chosen_shell, env_path, home, in_use, private_file};
use portable_pty::CommandBuilder;
use std::fs::{DirBuilder, File, Permissions};
use std::io;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};

/// Longest path a Unix socket can have, without the closing zero byte.
const SOCKET_LIMIT: usize = if cfg!(target_os = "macos") { 103 } else { 107 };

pub fn default_data_dir() -> PathBuf {
    let home = PathBuf::from(home());
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support").join(APP)
    } else {
        env_path("XDG_DATA_HOME")
            .unwrap_or_else(|| home.join(".local/share"))
            .join(APP)
    }
}

fn uid() -> u32 {
    // SAFETY: geteuid has no preconditions and cannot fail.
    unsafe { libc::geteuid() }
}

pub fn default_socket() -> PathBuf {
    let runtime = env_path("XDG_RUNTIME_DIR");
    // macOS gives every user a temporary folder of their own.
    let temporary = env_path("TMPDIR").filter(|_| cfg!(target_os = "macos"));
    socket_in(
        runtime.as_deref(),
        temporary.as_deref(),
        uid(),
        SOCKET_LIMIT,
    )
}

/// The first of the runtime folder, the user's temporary folder and `/tmp`
/// whose socket path is short enough to be used.
fn socket_in(runtime: Option<&Path>, temporary: Option<&Path>, uid: u32, limit: usize) -> PathBuf {
    let own = format!("{APP}-{uid}");
    let fallback = Path::new("/tmp").join(&own).join("core.sock");
    let runtime = runtime.map(|d| d.join(APP).join("core.sock"));
    let temporary = temporary.map(|d| d.join(&own).join("core.sock"));
    runtime
        .into_iter()
        .chain(temporary)
        .find(|socket| socket.as_os_str().len() <= limit)
        .unwrap_or(fallback)
}

/// Makes `dir` a folder of this user that nobody else can enter. A folder
/// that others can open is only changed when `tighten` says it is ours.
pub fn private_dir(dir: &Path, tighten: bool) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    let meta = std::fs::metadata(dir)?;
    let refuse = |why: &str| {
        let text = format!("refusing to use {}: {why}", dir.display());
        Err(io::Error::new(io::ErrorKind::PermissionDenied, text))
    };
    if meta.uid() != uid() {
        return refuse("it belongs to another user");
    }
    if meta.mode() & 0o077 != 0 {
        if !tighten {
            return refuse("other users can open it (it must be 0700)");
        }
        std::fs::set_permissions(dir, Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub struct Listener {
    inner: UnixListener,
    _lock: File,
}

impl Listener {
    pub fn bind(socket: &Path, is_default: bool) -> io::Result<Self> {
        let dir = socket.parent().ok_or(io::ErrorKind::InvalidInput)?;
        // Someone else's link in /tmp must not redirect us.
        if is_default && std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_symlink()) {
            return Err(io::Error::other(format!("{} is a link", dir.display())));
        }
        private_dir(dir, is_default)?;
        let mut lock_path = socket.as_os_str().to_owned();
        lock_path.push(".lock");
        let lock = private_file(Path::new(&lock_path))?;
        lock.try_lock().map_err(|_| in_use())?;
        match std::fs::symlink_metadata(socket) {
            Ok(meta) if meta.file_type().is_socket() => match UnixStream::connect(socket) {
                Ok(_) => return Err(in_use()),
                // Nothing listens: left over from a core that was killed.
                Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => {
                    std::fs::remove_file(socket)?
                }
                Err(e) => return Err(e),
            },
            Ok(_) => return Err(io::Error::other("the socket path is another kind of file")),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        let inner = UnixListener::bind(socket)?;
        std::fs::set_permissions(socket, Permissions::from_mode(0o600))?;
        #[cfg(target_os = "macos")]
        keep_from_cleanup(vec![socket.to_owned(), lock_path.into(), dir.to_owned()]);
        Ok(Self { inner, _lock: lock })
    }

    pub fn accept(&self) -> io::Result<Conn> {
        let (stream, _) = self.inner.accept()?;
        let (read, write) = (stream.try_clone()?, stream.try_clone()?);
        Ok(Conn {
            peer: peer(&stream),
            read: Box::new(read),
            write: Box::new(write),
            close: Box::new(move || {
                let _ = stream.shutdown(std::net::Shutdown::Both);
            }),
        })
    }
}

/// macOS deletes temporary files left alone for three days, which would cut
/// every later window off from a core that runs that long.
#[cfg(target_os = "macos")]
fn keep_from_cleanup(paths: Vec<PathBuf>) {
    use std::os::unix::ffi::OsStrExt;
    let paths: Vec<std::ffi::CString> = paths
        .iter()
        .filter_map(|p| std::ffi::CString::new(p.as_os_str().as_bytes()).ok())
        .collect();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(std::time::Duration::from_secs(6 * 60 * 60));
            for path in &paths {
                // SAFETY: a zero-ended path; a null time means "now".
                unsafe { libc::utimes(path.as_ptr(), std::ptr::null()) };
            }
        }
    });
}

/// The terminal closing must not take the core and its shells with it.
/// The other end of `Listener`, for the hooks of an agent.
/// The process at the other end, or the one that began to listen there.
#[cfg(target_os = "linux")]
pub fn peer(stream: &UnixStream) -> Option<u32> {
    use std::os::fd::AsRawFd;
    let mut found = libc::ucred {
        pid: 0,
        uid: 0,
        gid: 0,
    };
    let mut size = size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: both pointers are to live values of the size that is given.
    let result = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&raw mut found).cast(),
            &raw mut size,
        )
    };
    (result == 0 && found.pid > 0).then_some(found.pid as u32)
}

/// The process at the other end.
#[cfg(target_os = "macos")]
fn peer(stream: &UnixStream) -> Option<u32> {
    use std::os::fd::AsRawFd;
    let mut pid: libc::pid_t = 0;
    let mut size = size_of::<libc::pid_t>() as libc::socklen_t;
    // SAFETY: both pointers are to live values of the size that is given.
    let result = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            (&raw mut pid).cast(),
            &raw mut size,
        )
    };
    u32::try_from(pid)
        .ok()
        .filter(|pid| result == 0 && *pid > 0)
}

/// Only needed where apps can be controlled.
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn peer(_: &UnixStream) -> Option<u32> {
    None
}

pub fn connect(socket: &Path) -> io::Result<UnixStream> {
    let core = UnixStream::connect(socket)?;
    core.set_write_timeout(Some(std::time::Duration::from_secs(2)))?;
    Ok(core)
}

pub fn prepare_process() {
    // SAFETY: setting a signal to "ignore" installs no handler code.
    unsafe { libc::signal(libc::SIGHUP, libc::SIG_IGN) };
}

/// Signals the process group of a shell or of its foreground program.
pub fn signal_group(group: i32, force: bool) {
    let signal = if force { libc::SIGKILL } else { libc::SIGHUP };
    // 0 and 1 would reach far more than one shell.
    if group > 1 {
        // SAFETY: killpg only takes numbers; a dead group is an error we ignore.
        unsafe { libc::killpg(group, signal) };
    }
}

/// Makes a named pipe that only the user can open.
pub fn named_pipe(path: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes())?;
    // SAFETY: a zero-ended path that outlives the call.
    if unsafe { libc::mkfifo(path.as_ptr(), 0o600) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// Opens both ends of a named pipe without waiting, so that a thread that waits
/// for either goes on.
pub fn open_pipe(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    let mut options = File::options();
    options.read(true).write(true);
    options.custom_flags(libc::O_NONBLOCK).open(path)
}

pub fn hostname() -> String {
    let mut buf = [0u8; 256];
    // SAFETY: the buffer is valid for the length passed.
    let failed = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } != 0;
    let end = buf.iter().position(|&c| c == 0).unwrap_or(0);
    if failed {
        String::new()
    } else {
        String::from_utf8_lossy(&buf[..end]).into_owned()
    }
}

/// The user's shell: `$SHELL`, except on macOS, where it is the one in the
/// user record, as in Terminal.app.
pub fn user_shell() -> String {
    chosen_shell().unwrap_or_else(|| {
        let mut default = CommandBuilder::new_default_prog();
        if cfg!(target_os = "macos") {
            // Without the variable the user record is asked.
            default.env_remove("SHELL");
        }
        default.get_shell()
    })
}

/// The folder a process is in.
#[cfg(target_os = "linux")]
pub fn process_cwd(pid: u32) -> Option<String> {
    let path = std::fs::read_link(format!("/proc/{pid}/cwd")).ok()?;
    path.into_os_string().into_string().ok()
}

/// The folder a process is in.
#[cfg(target_os = "macos")]
pub fn process_cwd(pid: u32) -> Option<String> {
    // SAFETY: all zeroes is a valid value of this plain C struct.
    let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
    let size = libc::c_int::try_from(size_of_val(&info)).ok()?;
    let pid = libc::c_int::try_from(pid).ok()?;
    let into = (&raw mut info).cast();
    // SAFETY: `into` is writable for the `size` bytes passed.
    let got = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDVNODEPATHINFO, 0, into, size) };
    if got != size {
        return None;
    }
    let path = info.pvi_cdir.vip_path.as_flattened().iter();
    let bytes: Vec<u8> = path.take_while(|&&c| c != 0).map(|&c| c as u8).collect();
    String::from_utf8(bytes).ok().filter(|p| !p.is_empty())
}

/// The process that started another one.
#[cfg(target_os = "macos")]
pub fn parent(pid: u32) -> Option<u32> {
    // SAFETY: all zeroes is a valid value of this plain C struct.
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = libc::c_int::try_from(size_of_val(&info)).ok()?;
    let pid = libc::c_int::try_from(pid).ok()?;
    let into = (&raw mut info).cast();
    // SAFETY: `into` is writable for the `size` bytes passed.
    let got = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, into, size) };
    (got == size).then_some(info.pbi_ppid)
}

/// The arguments and the environment of a process of the same user, each ended
/// by a zero byte.
#[cfg(target_os = "macos")]
pub fn process_words(pid: u32) -> Option<Vec<u8>> {
    let mut name = [
        libc::CTL_KERN,
        libc::KERN_PROCARGS2,
        libc::c_int::try_from(pid).ok()?,
    ];
    // All that a process can be given (`ARG_MAX`), and the count before it.
    let mut words = vec![0u8; (1 << 20) + size_of::<libc::c_int>()];
    let mut size = words.len();
    // SAFETY: `name` has the three numbers that are announced, `words` is
    // writable for `size` bytes, and nothing is set.
    let result = unsafe {
        libc::sysctl(
            name.as_mut_ptr(),
            3,
            words.as_mut_ptr().cast(),
            &raw mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    words.truncate(size);
    (result == 0).then_some(words)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn process_cwd(_pid: u32) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(target_os = "macos")]
    fn a_process_is_known_by_its_socket_its_parent_and_its_environment() {
        let (one, _other) = UnixStream::pair().unwrap();
        let own = std::process::id();
        assert_eq!(peer(&one), Some(own));
        assert_eq!(parent(own), Some(std::os::unix::process::parent_id()));
        let home = format!("HOME={}", std::env::var("HOME").unwrap());
        let words = process_words(own).unwrap();
        let mut words = words.split(|b| *b == 0);
        assert!(words.any(|one| one == home.as_bytes()));
    }

    #[test]
    fn socket_paths_stay_short_enough() {
        let mac = Path::new("/var/folders/ab/abcdefghij0123456789abcdefghij/T/");
        let fits = socket_in(None, Some(mac), 501, 103);
        assert_eq!(fits, mac.join("skanda-501/core.sock"));
        let long = PathBuf::from(format!("/{}", "x".repeat(90)));
        let fallback = Path::new("/tmp/skanda-501/core.sock");
        assert_eq!(socket_in(None, Some(&long), 501, 103), fallback);
        assert_eq!(socket_in(Some(&long), None, 501, 103), fallback);
        assert_eq!(socket_in(None, None, 501, 103), fallback);
        assert_eq!(
            socket_in(Some(Path::new("/run/user/501")), Some(mac), 501, 103),
            Path::new("/run/user/501/skanda/core.sock")
        );
    }
}

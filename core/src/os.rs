//! What differs between systems: default paths, private folders, the socket,
//! processes and the user's shell. See `os/unix.rs` and `os/windows.rs`.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

const APP: &str = "skanda";

/// One accepted connection.
pub struct Conn {
    /// The process that connected, where the system says it.
    pub peer: Option<u32>,
    pub read: Box<dyn Read + Send>,
    pub write: Box<dyn Write + Send>,
    /// Ends both directions, waking a thread blocked on either.
    pub close: Box<dyn Fn() + Send + Sync>,
}

pub fn home() -> String {
    std::env::home_dir()
        .and_then(|h| h.into_os_string().into_string().ok())
        .unwrap_or_else(|| "/".into())
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

/// The shell named for new chats, instead of the system's choice.
fn chosen_shell() -> Option<String> {
    std::env::var("CORE_SHELL").ok().filter(|s| !s.is_empty())
}

fn in_use() -> io::Error {
    io::Error::new(
        io::ErrorKind::AddrInUse,
        "another core is using this socket",
    )
}

/// Opens `path` readable only by the user, creating it if needed.
pub fn private_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        options.mode(0o600);
        let file = options.open(path)?;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        Ok(file)
    }
    // The access list of the profile folder, which it inherits, does this.
    #[cfg(windows)]
    options.open(path)
}

#[cfg_attr(unix, path = "os/unix.rs")]
#[cfg_attr(windows, path = "os/windows.rs")]
mod imp;

pub use imp::*;

//! `core`: owns the shells and keeps them alive while no window is open.

mod agent;
mod awake;
mod client;
mod copy;
mod desktop;
mod files;
mod hub;
#[cfg(target_os = "linux")]
mod load;
mod os;
mod proto;
mod pull;
mod rules;
mod shell;
mod store;
mod talk;
mod term;
mod tools;

use std::io;
use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "usage: core [--socket <path>] [--data-dir <path>] [--print-socket]";

#[derive(Default)]
struct Args {
    socket: Option<PathBuf>,
    data_dir: Option<PathBuf>,
    print_socket: bool,
}

fn parse(mut args: impl Iterator<Item = std::ffi::OsString>) -> Option<Args> {
    let mut out = Args::default();
    while let Some(arg) = args.next() {
        let mut path = || std::path::absolute(args.next()?).ok();
        match arg.to_str()? {
            "--socket" => out.socket = Some(path()?),
            "--data-dir" => out.data_dir = Some(path()?),
            "--print-socket" => out.print_socket = true,
            _ => return None,
        }
    }
    Some(out)
}

fn run(args: Args) -> Result<(), Box<dyn std::error::Error>> {
    let is_default = args.socket.is_none();
    let socket = args.socket.unwrap_or_else(os::default_socket);
    if args.print_socket {
        println!("{}", socket.display());
        return Ok(());
    }
    let data_dir = args.data_dir.unwrap_or_else(os::default_data_dir);
    os::private_dir(&data_dir, true)?;
    let lock = os::private_file(&data_dir.join("core.lock"))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => {
            eprintln!(
                "core: already running for {}; nothing to do",
                data_dir.display()
            );
            return Ok(());
        }
        Err(std::fs::TryLockError::Error(e)) => return Err(e.into()),
    }
    // The socket before the database, so that a second core never touches it.
    let listener = os::Listener::bind(&socket, is_default)?;
    os::prepare_process();
    let database = data_dir.join("core.db");
    drop(os::private_file(&database)?);
    let store = store::Store::open(&database)?;
    let scripts = shell::install_scripts(&data_dir)?;
    let hub = hub::Hub::new(store, scripts, socket)?;
    hub.reopen();
    hub.look_at_desktop();
    #[cfg(target_os = "linux")]
    load::watch(hub.clone());
    loop {
        match listener.accept() {
            Ok(conn) => client::serve(&hub, conn),
            Err(e) if e.kind() == io::ErrorKind::ConnectionAborted => {}
            Err(e) => {
                eprintln!("core: accept: {e}");
                // Usually out of file descriptors; give closing ones a moment.
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        }
    }
}

/// `core --stop-control [--socket <path>]`, for a key that the user sets up in
/// the desktop. It tells the running core to end all control by agents.
fn stop_control(words: Vec<String>) -> ExitCode {
    let socket = match &words[..] {
        [] => os::default_socket(),
        [name, path] if name == "--socket" => path.into(),
        _ => {
            eprintln!("usage: core --stop-control [--socket <path>]");
            return ExitCode::from(2);
        }
    };
    if client::ask(&socket, "control.stop") {
        ExitCode::SUCCESS
    } else {
        eprintln!("core: nothing runs at {}", socket.display());
        ExitCode::FAILURE
    }
}

fn main() -> ExitCode {
    let mut words = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned());
    match words.next().as_deref() {
        Some("--hook") => {
            agent::hook();
            return ExitCode::SUCCESS;
        }
        Some("--place") => {
            let name = words.next().unwrap_or_default();
            agent::place(&name, &words.collect::<Vec<_>>());
            return ExitCode::SUCCESS;
        }
        Some("--stop-control") => {
            return stop_control(words.collect());
        }
        #[cfg(target_os = "macos")]
        Some("--mark") => return desktop::show_mark(),
        Some("--tools") => {
            tools::serve();
            return ExitCode::SUCCESS;
        }
        _ => {}
    }
    let Some(args) = parse(std::env::args_os().skip(1)) else {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    };
    match run(args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("core: {e}");
            ExitCode::FAILURE
        }
    }
}

//! Starting shells, and the threads that move bytes to and from them.

use crate::agent;
use crate::hub::Hub;
use crate::os;
use crate::proto::Error;
use crate::store::{More, Record};
use crate::term;
use crate::tools;
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, SyncSender, channel, sync_channel};
use std::sync::{Arc, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// Longest that output of a busy shell waits to be sent in one piece.
const COALESCE: Duration = Duration::from_millis(4);
/// Output within one `COALESCE` window that counts as busy.
const BUSY: usize = 8 << 10;
const CHUNK: usize = 64 << 10;
/// Typed input a shell has not yet read, beyond which more is dropped.
const INPUT_LIMIT: usize = 8 << 20;

/// This program, for the hooks of agents.
static PROGRAM: OnceLock<PathBuf> = OnceLock::new();

pub fn own_program() -> Option<&'static Path> {
    PROGRAM.get().map(PathBuf::as_path)
}

/// Where this program can be found for as long as the core runs. An AppImage
/// takes its files away when the window closes, so its core leaves a copy.
fn program(scripts: &Path) -> io::Result<PathBuf> {
    let own = std::env::current_exe()?;
    if std::env::var_os("APPIMAGE").is_none() {
        return Ok(own);
    }
    let (copy, new) = (scripts.join("core"), scripts.join("core.new"));
    std::fs::copy(own, &new)?;
    std::fs::rename(new, &copy)?;
    Ok(copy)
}

/// Writes the shell integration files; returns their folder.
pub fn install_scripts(data_dir: &Path) -> io::Result<PathBuf> {
    let dir = data_dir.join("shell");
    os::private_dir(&dir.join("zsh"), true)?;
    for (name, text) in [
        ("zsh/.zshenv", include_str!("../shell/zsh.zsh")),
        ("bash.sh", include_str!("../shell/bash.sh")),
        ("fish.fish", include_str!("../shell/fish.fish")),
        ("pwsh.ps1", include_str!("../shell/pwsh.ps1")),
    ] {
        let mut file = os::private_file(&dir.join(name))?;
        file.set_len(0)?;
        file.write_all(text.as_bytes())?;
    }
    let program = program(&dir)?;
    let program = PROGRAM.get_or_init(|| program);
    for (name, value) in [
        ("claude.json", agent::settings(program, &[])),
        (
            "orchestrator.json",
            agent::settings(program, &tools::orchestrator_rules()),
        ),
        ("tools.json", tools::config(program)),
    ] {
        let mut file = os::private_file(&dir.join(name))?;
        file.set_len(0)?;
        file.write_all(value.to_string().as_bytes())?;
    }
    Ok(dir)
}

/// The shells that get integration, going by the name of their program.
#[derive(Debug, PartialEq, Eq)]
enum Kind {
    Zsh,
    Bash,
    Fish,
    PowerShell,
    Cmd,
    Other,
}

fn kind(shell: &str) -> Kind {
    let name = shell.rsplit(['/', '\\']).next().unwrap_or(shell);
    let name = name.to_ascii_lowercase();
    match name.strip_suffix(".exe").unwrap_or(&name) {
        "zsh" => Kind::Zsh,
        "bash" => Kind::Bash,
        "fish" => Kind::Fish,
        "pwsh" | "powershell" => Kind::PowerShell,
        "cmd" => Kind::Cmd,
        _ => Kind::Other,
    }
}

/// Does the user's shell say when it stands at a prompt?
pub fn reports_prompts() -> bool {
    !matches!(kind(&os::user_shell()), Kind::Cmd | Kind::Other)
}

/// Can a program be started there with named pipes in place of the terminal?
pub fn takes_pipes() -> bool {
    cfg!(unix) && matches!(kind(&os::user_shell()), Kind::Zsh | Kind::Bash | Kind::Fish)
}

/// Runs the integration after the user's profile. Read as text, so that the
/// execution policy for script files does not apply to it.
const POWERSHELL: &str =
    "try { . ([ScriptBlock]::Create([IO.File]::ReadAllText($env:TA_SCRIPT))) } catch {}";

/// cmd's prompt, reporting the folder before the user's own prompt.
fn cmd_prompt(nonce: &str, own: Option<&str>) -> String {
    let own = own.filter(|p| !p.is_empty()).unwrap_or("$P$G");
    format!("$E]6973;{nonce};W;$P$E\\{own}")
}

/// The user's shell as a terminal of this system starts it: interactive, and
/// a login shell on macOS.
fn command(scripts: &Path, nonce: &str) -> CommandBuilder {
    let shell = os::user_shell();
    let login = cfg!(target_os = "macos");
    let mut cmd = match kind(&shell) {
        Kind::Zsh => {
            let mut cmd = CommandBuilder::new(&shell);
            if login {
                cmd.arg("-l");
            }
            if let Some(own) = std::env::var_os("ZDOTDIR") {
                cmd.env("TA_ZDOTDIR", own);
            }
            cmd.env("ZDOTDIR", scripts.join("zsh"));
            cmd.env("TA_NONCE", nonce);
            cmd
        }
        Kind::Bash => {
            let mut cmd = CommandBuilder::new(&shell);
            cmd.arg("--rcfile");
            let script = scripts.join("bash.sh").into_os_string();
            match script.to_str() {
                // Git Bash takes backslashes in a path for escapes.
                Some(path) if cfg!(windows) => cmd.arg(path.replace('\\', "/")),
                _ => cmd.arg(script),
            }
            cmd.arg("-i");
            // A login bash ignores --rcfile, so the script does the login part.
            // Git Bash needs it on Windows, where it must also stay in the
            // folder it was started in.
            if login || cfg!(windows) {
                cmd.env("TA_LOGIN", "1");
            }
            if cfg!(windows) {
                cmd.env("CHERE_INVOKING", "1");
            }
            cmd.env("TA_NONCE", nonce);
            cmd
        }
        Kind::Fish => {
            let mut cmd = CommandBuilder::new(&shell);
            if login {
                cmd.arg("-l");
            }
            // Runs after the user's configuration.
            cmd.arg("--init-command");
            cmd.arg("source $TA_SCRIPT; set -e TA_SCRIPT");
            cmd.env("TA_SCRIPT", scripts.join("fish.fish"));
            cmd.env("TA_NONCE", nonce);
            cmd
        }
        Kind::PowerShell => {
            let mut cmd = CommandBuilder::new(&shell);
            if login {
                cmd.arg("-Login");
            }
            cmd.args(["-NoLogo", "-NoExit", "-Command", POWERSHELL]);
            cmd.env("TA_SCRIPT", scripts.join("pwsh.ps1"));
            cmd.env("TA_NONCE", nonce);
            cmd
        }
        Kind::Cmd => {
            let mut cmd = CommandBuilder::new(&shell);
            let own = cmd.get_env("PROMPT").and_then(|p| p.to_str());
            let prompt = cmd_prompt(nonce, own);
            cmd.env("PROMPT", prompt);
            cmd
        }
        // Started with a `-` before its name, which makes it a login shell.
        Kind::Other if login => CommandBuilder::new_default_prog(),
        Kind::Other => CommandBuilder::new(&shell),
    };
    #[cfg(unix)]
    cmd.env("SHELL", &shell);
    // Left over from a terminal the core itself was started in.
    for name in [
        "COLUMNS",
        "LINES",
        "TERMCAP",
        "TMUX",
        "TMUX_PANE",
        "STY",
        "SHLVL",
        "TERM_PROGRAM",
        "TERM_PROGRAM_VERSION",
        "ELECTRON_RUN_AS_NODE",
    ] {
        cmd.env_remove(name);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    // An app started from the Finder has no locale, and without one a shell
    // garbles every letter outside ASCII. Terminal.app sets one too.
    if cfg!(target_os = "macos")
        && ["LC_ALL", "LC_CTYPE", "LANG"]
            .iter()
            .all(|name| cmd.get_env(name).is_none())
    {
        cmd.env("LANG", "en_US.UTF-8");
    }
    cmd
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols,
        rows,
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// Our own handle for typed input. portable-pty's writer types Enter and
/// end-of-file into the terminal when dropped, which would run a half-typed
/// command as a chat is closed.
#[cfg(unix)]
fn writer(master: &dyn MasterPty) -> io::Result<Box<dyn Write + Send>> {
    use std::os::fd::BorrowedFd;
    let fd = master.as_raw_fd().ok_or(io::ErrorKind::Unsupported)?;
    // SAFETY: `master` owns the descriptor and outlives this borrow.
    let fd = unsafe { BorrowedFd::borrow_raw(fd) }.try_clone_to_owned()?;
    Ok(Box::new(std::fs::File::from(fd)))
}

#[cfg(windows)]
fn writer(master: &dyn MasterPty) -> io::Result<Box<dyn Write + Send>> {
    master.take_writer().map_err(io::Error::other)
}

enum Message {
    Output(Vec<u8>),
    Exit { signalled: bool, code: u32 },
}

/// A running shell.
pub struct Pty {
    master: Box<dyn MasterPty + Send>,
    pub pid: Option<u32>,
    input: Sender<Vec<u8>>,
    unread: Arc<AtomicUsize>,
    /// Has a message once the shell has been waited for. Gone after `end`.
    exited: Option<Receiver<()>>,
    #[cfg(windows)]
    tree: Option<os::ProcessTree>,
    #[cfg(windows)]
    killer: Box<dyn portable_pty::ChildKiller + Send + Sync>,
}

impl Pty {
    pub fn spawn(
        hub: &Arc<Hub>,
        chat: u32,
        scripts: &Path,
        record: &Record,
        (cols, rows): (u16, u16),
        nonce: &str,
        socket: &Path,
    ) -> Result<Self, Error> {
        let failed = |e: &dyn std::fmt::Display| Error::new("spawn_failed", e.to_string());
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(|e| failed(&e))?;
        let mut cmd = command(scripts, nonce);
        cmd.cwd(&record.folder);
        // The core's own PWD would be wrong, and the right one keeps links.
        #[cfg(unix)]
        cmd.env("PWD", &record.folder);
        cmd.env_remove("OLDPWD");
        // How an agent started in this shell finds its way back here.
        cmd.env("SKANDA_CHAT", &record.key);
        cmd.env("SKANDA_SOCKET", socket);
        let (role, hooks) = match &record.more {
            More {
                orchestrator: true, ..
            } => ("orchestrator", "orchestrator.json"),
            More {
                parent: Some(_), ..
            } => ("worker", "claude.json"),
            _ => ("", "claude.json"),
        };
        cmd.env("SKANDA_ROLE", role);
        cmd.env("SKANDA_HOOKS", scripts.join(hooks));
        cmd.env("SKANDA_TOOLS", scripts.join("tools.json"));
        if let Some(program) = PROGRAM.get() {
            cmd.env("SKANDA_CORE", program);
        }
        cmd.env("SKANDA_AGENTS", agent::commands());
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| failed(&e))?;
        drop(pair.slave);
        let pid = child.process_id();
        #[cfg(windows)]
        let killer = child.clone_killer();
        // Without a job only the shell itself can be ended.
        #[cfg(windows)]
        let tree = child
            .as_raw_handle()
            .and_then(|process| os::ProcessTree::new(process).ok());
        let master = pair.master;
        let mut reader = master.try_clone_reader().map_err(|e| failed(&e))?;
        let mut writer = writer(&*master).map_err(|e| failed(&e))?;

        let (input, typed) = channel::<Vec<u8>>();
        let unread = Arc::new(AtomicUsize::new(0));
        let written = unread.clone();
        thread::spawn(move || {
            for data in typed {
                if writer.write_all(&data).is_err() {
                    break;
                }
                written.fetch_sub(data.len(), Ordering::Relaxed);
            }
        });

        let (output, messages) = sync_channel(8);
        let from_reader = output.clone();
        let answer = cfg!(windows).then(|| {
            let (input, unread) = (input.clone(), unread.clone());
            move || {
                let cursor = b"\x1b[1;1R".to_vec();
                unread.fetch_add(cursor.len(), Ordering::Relaxed);
                let _ = input.send(cursor);
            }
        });
        thread::spawn(move || read(&mut *reader, &from_reader, answer));
        let (reaped, exited) = channel();
        thread::spawn(move || {
            let status = child.wait();
            let _ = reaped.send(());
            let (signalled, code) =
                status.map_or((true, 1), |s| (s.signal().is_some(), s.exit_code()));
            let _ = output.send(Message::Exit { signalled, code });
        });
        let hub = hub.clone();
        thread::spawn(move || pump(&hub, chat, &messages));

        Ok(Self {
            master,
            pid,
            input,
            unread,
            exited: Some(exited),
            #[cfg(windows)]
            tree,
            #[cfg(windows)]
            killer,
        })
    }

    /// Queues typed bytes. Never blocks.
    pub fn write(&self, data: Vec<u8>) {
        if self.unread.load(Ordering::Relaxed) + data.len() <= INPUT_LIMIT {
            self.unread.fetch_add(data.len(), Ordering::Relaxed);
            let _ = self.input.send(data);
        }
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        // Fails only once the shell is gone.
        let _ = self.master.resize(size(cols, rows));
    }

    /// Is a program other than the shell itself in front?
    #[cfg(unix)]
    pub fn busy(&self) -> bool {
        let front = self.master.process_group_leader();
        front.is_some() && front != self.pid.and_then(|p| i32::try_from(p).ok())
    }

    /// Only the shell integration can tell here.
    #[cfg(windows)]
    pub fn busy(&self) -> bool {
        false
    }

    /// Hangs up the program in front of the shell, which then shows its prompt
    /// again. `false` where that is not possible. With `force` it is killed.
    #[cfg_attr(windows, expect(unused_variables))]
    pub fn end_front(&self, force: bool) -> bool {
        #[cfg(unix)]
        if self.busy()
            && let Some(front) = self.master.process_group_leader()
        {
            os::signal_group(front, force);
            return true;
        }
        false
    }

    /// Hangs up the shell and its foreground program, and kills them if they
    /// are still there a second later. The thread ends when that is settled.
    #[cfg(unix)]
    pub fn end(&mut self) -> Option<JoinHandle<()>> {
        let exited = self.exited.take()?;
        if exited.try_recv().is_ok() {
            return None;
        }
        let groups = [
            self.pid.and_then(|p| i32::try_from(p).ok()),
            self.master.process_group_leader(),
        ];
        let signal = move |force| {
            groups
                .iter()
                .flatten()
                .for_each(|&g| os::signal_group(g, force));
        };
        signal(false);
        Some(thread::spawn(move || {
            if exited.recv_timeout(Duration::from_secs(1)) == Err(RecvTimeoutError::Timeout) {
                signal(true);
            }
        }))
    }

    #[cfg(unix)]
    pub fn kill(mut self) -> Option<JoinHandle<()>> {
        self.end()
    }

    /// Ends the shell and every process it started.
    #[cfg(windows)]
    pub fn end(&mut self) -> Option<JoinHandle<()>> {
        let exited = self.exited.take()?;
        match &self.tree {
            Some(tree) => tree.kill(),
            None if exited.try_recv().is_err() => {
                let _ = self.killer.kill();
            }
            None => {}
        }
        None
    }

    /// The same, and closes its console.
    #[cfg(windows)]
    pub fn kill(mut self) -> Option<JoinHandle<()>> {
        self.end();
        // Older Windows closes a console only once its output has been read,
        // which must not happen under the hub's lock.
        let (master, tree) = (self.master, self.tree);
        thread::spawn(move || drop((master, tree)));
        None
    }
}

/// Passes on what the shell prints. `answer` is for ConPTY's first question.
fn read(shell: &mut dyn Read, output: &SyncSender<Message>, mut answer: Option<impl FnOnce()>) {
    let mut buf = vec![0; CHUNK];
    let (mut seen, mut unwanted) = (0, false);
    loop {
        match shell.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let mut data = buf[..n].to_vec();
                // Only at the very start: later, a program may be asking.
                if seen < 256
                    && answer.is_some()
                    && term::take_cursor_query(&mut data)
                    && let Some(answer) = answer.take()
                {
                    answer();
                }
                seen += n.min(256);
                if !unwanted && !data.is_empty() && output.send(Message::Output(data)).is_err() {
                    // A console is only closed once its output has been read.
                    if !cfg!(windows) {
                        break;
                    }
                    unwanted = true;
                }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
}

/// Hands output to the hub: at once while the shell is quiet, in pieces of up
/// to `COALESCE` while it is busy.
fn pump(hub: &Arc<Hub>, chat: u32, messages: &Receiver<Message>) {
    let (mut window, mut in_window) = (Instant::now(), 0);
    // How long a silence the hub wants to be told of.
    let mut silence = None;
    loop {
        let first = if let Some(length) = silence {
            match messages.recv_timeout(length) {
                Err(RecvTimeoutError::Timeout) => {
                    hub.silent(chat);
                    silence = None;
                    continue;
                }
                other => other.ok(),
            }
        } else {
            messages.recv().ok()
        };
        let mut exit = None;
        let mut data = match first {
            Some(Message::Output(data)) => data,
            Some(Message::Exit { signalled, code }) => {
                exit = Some((signalled, code));
                Vec::new()
            }
            None => return,
        };
        if window.elapsed() >= COALESCE {
            (window, in_window) = (Instant::now(), 0);
        }
        while exit.is_none() && data.len() < CHUNK {
            let wait = if in_window + data.len() > BUSY {
                COALESCE.saturating_sub(window.elapsed())
            } else {
                Duration::ZERO
            };
            match messages.recv_timeout(wait) {
                Ok(Message::Output(more)) => data.extend(more),
                Ok(Message::Exit { signalled, code }) => exit = Some((signalled, code)),
                Err(_) => break,
            }
        }
        if exit.is_some() {
            // What the shell printed last may still be on its way.
            let until = Instant::now() + Duration::from_millis(200);
            while Instant::now() < until && data.len() < 16 * CHUNK {
                match messages.recv_timeout(Duration::from_millis(30)) {
                    Ok(Message::Output(more)) => data.extend(more),
                    _ => break,
                }
            }
        }
        in_window += data.len();
        if !data.is_empty() {
            match hub.output(chat, &data) {
                Some(wanted) => silence = wanted,
                None => return,
            }
        }
        if let Some((signalled, code)) = exit {
            hub.exited(chat, signalled, code);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shells_are_told_by_name() {
        assert_eq!(kind("/usr/bin/zsh"), Kind::Zsh);
        assert_eq!(kind("/bin/bash"), Kind::Bash);
        assert_eq!(kind(r"C:\Program Files\Git\bin\bash.exe"), Kind::Bash);
        assert_eq!(
            kind(r"C:\Program Files\PowerShell\7\PWSH.EXE"),
            Kind::PowerShell
        );
        assert_eq!(kind(r"C:\Windows\System32\cmd.exe"), Kind::Cmd);
        assert_eq!(kind("/bin/sh"), Kind::Other);
        assert_eq!(kind("/usr/bin/fish"), Kind::Fish);
    }

    #[test]
    fn cmd_keeps_the_users_prompt() {
        assert_eq!(cmd_prompt("n", None), r"$E]6973;n;W;$P$E\$P$G");
        assert_eq!(cmd_prompt("n", Some("$G ")), r"$E]6973;n;W;$P$E\$G ");
    }
}

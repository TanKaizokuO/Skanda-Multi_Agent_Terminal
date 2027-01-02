//! Runs the real binary in a temporary folder and talks to it as a window does.
#![allow(dead_code)]

#[cfg(windows)]
mod pipe;

#[cfg(windows)]
pub use pipe::Stream;
#[cfg(unix)]
pub type Stream = std::os::unix::net::UnixStream;

use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

/// PowerShell can take long to start on a busy machine.
pub const LIMIT: Duration = Duration::from_secs(if cfg!(windows) { 60 } else { 20 });

/// What a test types, in the language of the shell of this system.
#[derive(Clone, Copy)]
pub struct Sh(pub bool);

/// bash on Linux and macOS (3.2 there), PowerShell on Windows.
pub const SH: Sh = Sh(cfg!(windows));

impl Sh {
    fn pick(self, unix: impl Into<String>, windows: impl Into<String>) -> String {
        if self.0 { windows.into() } else { unix.into() }
    }

    /// Prints `tag-sum`, which the typed line itself does not contain.
    pub fn sum(self, tag: &str, a: u32, b: u32) -> String {
        self.pick(
            format!("echo {tag}-$(({a}+{b}))"),
            format!("echo \"{tag}-$({a}+{b})\""),
        )
    }

    /// Prints `tag-<the shell's process id>-`.
    pub fn pid(self, tag: &str) -> String {
        self.pick(format!("echo {tag}-$$-"), format!("echo \"{tag}-$PID-\""))
    }

    /// A command that does nothing.
    pub fn nothing(self) -> String {
        self.pick("true", "$null")
    }
}

/// The shell the tests run in. `CORE_TEST_SHELL` picks another one of the
/// same language, such as an older bash.
pub fn shell() -> String {
    if let Ok(shell) = std::env::var("CORE_TEST_SHELL") {
        return shell;
    }
    if cfg!(target_os = "macos") {
        "/bin/bash".into()
    } else if cfg!(windows) {
        let path = std::env::var_os("PATH").unwrap_or_default();
        std::env::split_paths(&path)
            .map(|dir| dir.join("pwsh.exe"))
            .find(|p| p.exists())
            .map_or_else(
                || "powershell.exe".into(),
                |p| p.to_str().unwrap().to_owned(),
            )
    } else {
        "/usr/bin/bash".into()
    }
}

/// A temporary folder, removed when dropped.
pub struct Dir(pub PathBuf);

impl Dir {
    pub fn new() -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let base = std::env::var_os("CORE_TEST_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = base.join(format!("t{}-{n}", std::process::id()));
        std::fs::create_dir_all(dir.join("home")).unwrap();
        let dir = dir.canonicalize().unwrap();
        // Windows answers in the long `\\?\` form, which shells do not use.
        let text = dir.to_str().unwrap();
        Self(PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(text)))
    }

    /// Creates a folder below the home folder.
    pub fn folder(&self, name: &str) -> String {
        let mut path = self.0.join("home");
        path.extend(name.split('/').filter(|part| !part.is_empty()));
        std::fs::create_dir_all(&path).unwrap();
        path.to_str().unwrap().to_owned()
    }

    pub fn home(&self) -> String {
        self.folder("")
    }

    pub fn socket(&self) -> PathBuf {
        if cfg!(windows) {
            let name = self.0.file_name().unwrap().to_str().unwrap();
            format!(r"\\.\pipe\skanda-test-{name}").into()
        } else {
            self.0.join("run/core.sock")
        }
    }

    pub fn data(&self) -> PathBuf {
        self.0.join("data")
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// What leads a program to a desktop.
pub const DISPLAY: [&str; 6] = [
    "WAYLAND_DISPLAY",
    "DISPLAY",
    "SWAYSOCK",
    "I3SOCK",
    "XDG_SESSION_TYPE",
    "DBUS_SESSION_BUS_ADDRESS",
];

/// The command for a core that keeps everything inside `dir`.
pub fn command(dir: &Dir, shell: &str) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_core"));
    cmd.arg("--socket")
        .arg(dir.socket())
        .arg("--data-dir")
        .arg(dir.data())
        .env("HOME", dir.home())
        .env("SHELL", shell)
        .env_remove("CORE_SHELL")
        .env_remove("ZDOTDIR")
        .env_remove("PROMPT_COMMAND")
        .stdin(Stdio::null());
    // The core connects to the desktop it is started in, which must never be
    // that of the person who runs the tests. See `desktop.rs`.
    for name in DISPLAY {
        cmd.env_remove(name);
    }
    cmd.env_remove("SKANDA_TRY_MAC_DESKTOP");
    // Where `SHELL` does not decide which shell runs.
    if cfg!(any(windows, target_os = "macos")) {
        cmd.env("CORE_SHELL", shell);
    }
    // PowerShell keeps its history below these.
    if cfg!(windows) {
        cmd.env("USERPROFILE", dir.home())
            .env("APPDATA", dir.folder("AppData/Roaming"))
            .env("LOCALAPPDATA", dir.folder("AppData/Local"))
            // The user's TEMP, read from the registry, is below the profile.
            .env("TEMP", dir.folder("AppData/Local/Temp"))
            .env("TMP", dir.folder("AppData/Local/Temp"))
            .env("POWERSHELL_UPDATECHECK", "Off")
            .env("POWERSHELL_TELEMETRY_OPTOUT", "1");
    }
    cmd
}

/// Is something listening on the socket or pipe?
fn listening(socket: &Path) -> bool {
    #[cfg(unix)]
    return Stream::connect(socket).is_ok();
    #[cfg(windows)]
    return Stream::probe(socket);
}

/// Is the process with this id still there?
pub fn alive(pid: u64) -> bool {
    if cfg!(target_os = "linux") {
        Path::new(&format!("/proc/{pid}")).exists()
    } else if cfg!(windows) {
        let filter = format!("PID eq {pid}");
        let out = Command::new("tasklist")
            .args(["/NH", "/FI", &filter])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).contains(&format!(" {pid} "))
    } else {
        let out = Command::new("kill").args(["-0", &pid.to_string()]).output();
        out.unwrap().status.success()
    }
}

/// Waits for a process to end.
pub fn gone(pid: u64) {
    let until = Instant::now() + LIMIT;
    while alive(pid) {
        assert!(Instant::now() < until, "process {pid} still running");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// The text on screen. A Windows console draws with escape sequences between
/// the words, so they are taken out there.
pub fn screen(bytes: &[u8]) -> std::borrow::Cow<'_, [u8]> {
    if !cfg!(windows) {
        return bytes.into();
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i..] {
            [0x1b, b'[', ..] => {
                let rest = &bytes[i + 2..];
                let end = rest.iter().position(|c| (0x40..=0x7e).contains(c));
                let end = end.unwrap_or(rest.len());
                // Runs of spaces come as "move right".
                if rest.get(end) == Some(&b'C') {
                    let count = std::str::from_utf8(&rest[..end]).unwrap_or("");
                    out.resize(out.len() + count.parse().unwrap_or(1), b' ');
                }
                i += 3 + end;
            }
            [0x1b, b']', ..] => {
                let end = bytes[i + 2..].iter().position(|&c| c == 7 || c == 0x1b);
                i += 3 + end.unwrap_or(bytes.len());
            }
            [0x1b, ..] => i += 2,
            [c, ..] => {
                out.push(c);
                i += 1;
            }
            [] => break,
        }
    }
    out.into()
}

pub struct Core(pub Child);

impl Core {
    pub fn start(dir: &Dir, shell: &str) -> Self {
        Self::spawn(dir, command(dir, shell))
    }

    pub fn spawn(dir: &Dir, mut cmd: Command) -> Self {
        let mut core = Core(cmd.spawn().unwrap());
        let until = Instant::now() + LIMIT;
        while !listening(&dir.socket()) {
            assert!(core.0.try_wait().unwrap().is_none(), "core ended at start");
            assert!(Instant::now() < until, "core did not listen");
            std::thread::sleep(Duration::from_millis(5));
        }
        core
    }

    pub fn wait(&mut self) -> std::process::ExitStatus {
        let until = Instant::now() + LIMIT;
        loop {
            if let Some(status) = self.0.try_wait().unwrap() {
                return status;
            }
            assert!(Instant::now() < until, "core did not end");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub struct Window {
    pub stream: Stream,
    pending: Vec<u8>,
    next_id: u64,
    /// Latest state of each chat, from events and results.
    pub chats: HashMap<u64, Value>,
    /// Terminal output received per chat.
    pub output: HashMap<u64, Vec<u8>>,
    pub events: Vec<Value>,
    responses: HashMap<u64, Value>,
}

pub fn frame(kind: u8, body: &[u8]) -> Vec<u8> {
    let mut out = (body.len() as u32 + 1).to_le_bytes().to_vec();
    out.push(kind);
    out.extend_from_slice(body);
    out
}

pub fn contains(hay: &[u8], needle: &str) -> bool {
    hay.windows(needle.len()).any(|w| w == needle.as_bytes())
}

/// The columns of a terminal in a test.
const WIDE: u32 = 200;

impl Window {
    /// Connects without saying hello.
    pub fn raw(socket: &Path) -> Self {
        let stream = Stream::connect(socket).unwrap();
        #[cfg(unix)]
        {
            stream.set_read_timeout(Some(LIMIT)).unwrap();
            stream.set_write_timeout(Some(LIMIT)).unwrap();
        }
        Self {
            stream,
            pending: Vec::new(),
            next_id: 0,
            chats: HashMap::new(),
            output: HashMap::new(),
            events: Vec::new(),
            responses: HashMap::new(),
        }
    }

    pub fn new(dir: &Dir) -> Self {
        let mut window = Self::raw(&dir.socket());
        window.ok("hello", json!({"protocol": 1}));
        window
    }

    pub fn send(&mut self, method: &str, params: Value) -> u64 {
        self.next_id += 1;
        let request = json!({"id": self.next_id, "method": method, "params": params});
        let bytes = frame(0, request.to_string().as_bytes());
        self.stream.write_all(&bytes).unwrap();
        self.next_id
    }

    /// Reads one frame and files it. `false` when the core closed.
    pub fn step(&mut self) -> bool {
        loop {
            if self.pending.len() >= 4 {
                let len = u32::from_le_bytes(self.pending[..4].try_into().unwrap()) as usize;
                if self.pending.len() >= 4 + len {
                    let body: Vec<u8> = self.pending.drain(..4 + len).skip(4).collect();
                    self.file(&body);
                    return true;
                }
            }
            let mut buf = [0; 64 << 10];
            match self.stream.read(&mut buf) {
                Ok(0) => return false,
                Ok(n) => self.pending.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => return false,
                Err(e) => {
                    let shown = self.output.values().map(|o| String::from_utf8_lossy(o));
                    let shown: Vec<_> = shown.collect();
                    panic!("read: {e}\nchats: {:?}\nshown: {shown:?}", self.chats)
                }
            }
        }
    }

    fn file(&mut self, body: &[u8]) {
        if body[0] == 1 {
            let chat = u32::from_le_bytes(body[1..5].try_into().unwrap());
            let out = self.output.entry(chat.into()).or_default();
            out.extend_from_slice(&body[5..]);
            return;
        }
        assert_eq!(body[0], 0);
        let message: Value = serde_json::from_slice(&body[1..]).unwrap();
        if let Some(id) = message["id"].as_u64() {
            self.responses.insert(id, message);
            return;
        }
        match message["event"].as_str().unwrap() {
            "chat.updated" => {
                let chat = message["data"]["chat"].clone();
                self.chats.insert(chat["id"].as_u64().unwrap(), chat);
            }
            "chat.removed" => {
                self.chats
                    .remove(&message["data"]["chat"].as_u64().unwrap());
            }
            _ => {}
        }
        self.events.push(message);
    }

    pub fn until(&mut self, what: &str, done: impl Fn(&Self) -> bool) {
        let until = Instant::now() + LIMIT;
        while !done(self) {
            assert!(Instant::now() < until, "timed out waiting for {what}");
            assert!(self.step(), "core closed while waiting for {what}");
        }
    }

    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.send(method, params);
        self.response(id)
    }

    /// The answer to a request that was sent, with the words of an error.
    pub fn said(&mut self, id: u64) -> Result<Value, String> {
        self.until("an answer", |w| w.responses.contains_key(&id));
        let mut response = self.responses.remove(&id).unwrap();
        match response.get("error") {
            Some(e) => Err(e["message"].as_str().unwrap().to_owned()),
            None => Ok(response["result"].take()),
        }
    }

    /// Waits for the answer to a request that was sent.
    pub fn response(&mut self, id: u64) -> Result<Value, String> {
        self.until("an answer", |w| w.responses.contains_key(&id));
        let mut response = self.responses.remove(&id).unwrap();
        match response.get("error") {
            Some(e) => Err(e["code"].as_str().unwrap().to_owned()),
            None => Ok(response["result"].take()),
        }
    }

    pub fn ok(&mut self, method: &str, params: Value) -> Value {
        self.call(method, params)
            .unwrap_or_else(|e| panic!("{method}: {e}"))
    }

    /// Creates a chat in `folder` and attaches to it.
    pub fn chat(&mut self, folder: &str) -> u64 {
        let chat = self.ok(
            "chat.create",
            json!({"folder": folder, "cols": WIDE, "rows": 24}),
        );
        let id = chat["id"].as_u64().unwrap();
        self.attach(id);
        // A console takes a while to start; wait for its integration.
        if cfg!(windows) {
            self.prompts(id, 1);
        }
        id
    }

    /// Waits until the integration has reported `count` times or more.
    pub fn prompts(&mut self, chat: u64, count: usize) {
        self.until("a report from the prompt", |w| {
            w.output.get(&chat).is_some_and(|o| {
                let report = b"\x1b]6973;";
                o.windows(report.len()).filter(|w| w == report).count() >= count
            })
        });
    }

    pub fn attach(&mut self, chat: u64) {
        // A wrapped line is drawn with codes in the middle of its words, which
        // would cut the text a test looks for. The prompt has the name of the
        // computer in it, which can be long, so every terminal is a wide one.
        self.ok(
            "chat.attach",
            json!({"chat": chat, "cols": WIDE, "rows": 24}),
        );
    }

    pub fn input(&mut self, chat: u64, text: &str) {
        let mut body = (chat as u32).to_le_bytes().to_vec();
        body.extend_from_slice(text.as_bytes());
        self.stream.write_all(&frame(2, &body)).unwrap();
    }

    pub fn saw(&mut self, chat: u64, text: &str) {
        self.until(text, |w| {
            w.output
                .get(&chat)
                .is_some_and(|o| contains(&screen(o), text))
        });
    }

    pub fn field(&mut self, chat: u64, name: &str, value: Value) {
        let what = format!("{name} = {value}");
        self.until(&what, |w| {
            w.chats.get(&chat).is_some_and(|c| c[name] == value)
        });
    }

    /// Waits until the separate copy of a chat has `files` changes to keep.
    pub fn copied(&mut self, chat: u64, files: u64) {
        self.until(&format!("{files} files to keep"), |w| {
            w.chats
                .get(&chat)
                .is_some_and(|c| c["copy"]["filesChanged"] == files && c["copy"]["ready"] == true)
        });
    }

    pub fn history(&mut self, folder: &str) -> Vec<Value> {
        let items = self.ok("history.list", json!({"folder": folder}));
        items.as_array().unwrap().clone()
    }
}

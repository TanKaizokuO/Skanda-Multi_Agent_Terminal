//! Coding agents: which commands start one, and what one is doing.
//!
//! Claude Code says what it does through its hooks: the shell integration
//! starts it with our settings file, and each hook runs this same program,
//! which passes the news on. Any other agent is followed by its output: these
//! programs keep something moving on the screen for as long as they work.

use crate::os;
use crate::proto::json_frame;
use serde_json::{Value, json};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The command of each known agent, and its name.
const KNOWN: [(&str, &str); 12] = [
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("gemini", "Gemini CLI"),
    ("opencode", "OpenCode"),
    ("aider", "Aider"),
    ("cursor-agent", "Cursor Agent"),
    ("copilot", "Copilot CLI"),
    ("amp", "Amp"),
    ("qwen", "Qwen Code"),
    ("crush", "Crush"),
    ("goose", "Goose"),
    ("droid", "Droid"),
];

/// The agent a command starts, and its name.
pub fn known(command: &str) -> Option<(&'static str, &'static str)> {
    KNOWN.into_iter().find(|(c, _)| *c == command)
}

/// The commands of all known agents, for the shell integration.
pub fn commands() -> String {
    KNOWN.map(|(command, _)| command).join(" ")
}

/// What brings a conversation back, for agents that tell its id.
pub fn resume_command(agent: &str, session: &str) -> Option<String> {
    let safe = session
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-');
    (agent == "claude" && safe && !session.is_empty()).then(|| format!("claude --resume {session}"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Idle,
    Working,
    NeedsYou,
    Finished,
}

impl Status {
    pub fn name(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Working => "working",
            Self::NeedsYou => "needs_you",
            Self::Finished => "finished",
        }
    }

    /// In the middle of something.
    pub fn at_work(self) -> bool {
        matches!(self, Self::Working | Self::NeedsYou)
    }
}

/// Output with pauses shorter than this is one stretch of work.
const PAUSE: Duration = Duration::from_millis(1500);
/// A stretch this long means that the agent is at work.
const STRETCH: Duration = Duration::from_millis(1500);
/// Silence this long means that it has stopped.
const SILENCE: Duration = Duration::from_secs(4);
/// Output this soon after typing is only its echo.
const ECHO: Duration = Duration::from_millis(400);

/// An agent running in a chat.
pub struct Agent {
    pub id: &'static str,
    pub status: Status,
    /// It reports by itself, so its output is not watched.
    pub reports: bool,
    /// The top of the repository it works in, or its folder. Unknown when it
    /// was not started through the shell integration.
    pub at: Option<String>,
    /// The tool whose question the user has to answer.
    asks: Option<String>,
    /// The user has given it something to do.
    asked: bool,
    typed: Option<Instant>,
    stretch: Option<(Instant, Instant)>,
}

impl Agent {
    pub fn new(id: &'static str) -> Self {
        Self {
            id,
            status: Status::Idle,
            reports: false,
            at: None,
            asks: None,
            asked: false,
            typed: None,
            stretch: None,
        }
    }

    /// Takes one of the events that `settings` asks for.
    pub fn event(&mut self, event: &str, tool: &str, helper: bool) {
        self.reports = true;
        let next = match event {
            "SessionStart" if self.status == Status::Working => return,
            "SessionStart" | "Interrupt" => Status::Idle,
            "UserPromptSubmit" => Status::Working,
            // Something went wrong, such as a usage limit.
            "PermissionRequest" | "StopFailure" | "PreToolUse" => Status::NeedsYou,
            // The end of another tool answers no question.
            "PostToolUse" | "PostToolUseFailure" => {
                let answered = self.asks.as_deref().is_none_or(|t| t == tool);
                if !answered || (helper && self.status != Status::NeedsYou) {
                    return;
                }
                Status::Working
            }
            "Stop" if !helper => Status::Finished,
            _ => return,
        };
        self.asks = (next == Status::NeedsYou).then(|| tool.to_owned());
        self.status = next;
    }

    /// The user typed. `true` when that changes the status.
    pub fn input(&mut self, data: &[u8], now: Instant) -> bool {
        // What the terminal itself answers, and arrow keys, begin with Escape.
        if data.first() == Some(&0x1b) {
            return false;
        }
        self.typed = Some(now);
        let enter = data.contains(&b'\r');
        self.asked |= enter;
        let before = self.status;
        self.status = match before {
            Status::Finished => Status::Idle,
            // Permission is given with Enter or a number. These two ask several
            // things in a row, and tell when they are done.
            Status::NeedsYou
                if self.reports
                    && !matches!(
                        self.asks.as_deref(),
                        Some("AskUserQuestion" | "ExitPlanMode")
                    )
                    && (enter || data.iter().all(u8::is_ascii_digit)) =>
            {
                Status::Working
            }
            other => other,
        };
        before != self.status
    }

    /// It printed something. `true` when that changes the status.
    pub fn output(&mut self, now: Instant) -> bool {
        if self.reports || !self.asked || self.typed.is_some_and(|t| now - t < ECHO) {
            return false;
        }
        let start = match self.stretch {
            Some((start, last)) if now - last < PAUSE => start,
            _ => now,
        };
        self.stretch = Some((start, now));
        let works = now - start >= STRETCH && self.status != Status::Working;
        if works {
            self.status = Status::Working;
        }
        works
    }

    /// How long a silence would mean that it has stopped.
    pub fn silence(&self) -> Option<Duration> {
        (!self.reports && self.status == Status::Working).then_some(SILENCE)
    }

    /// Looks at the clock. `true` when that changes the status.
    pub fn tick(&mut self, now: Instant) -> bool {
        let silent = self.stretch.is_some_and(|(_, last)| now - last >= SILENCE);
        let stopped = !self.reports && self.status == Status::Working && silent;
        if stopped {
            self.status = Status::Finished;
        }
        stopped
    }

    /// It asked the terminal to notify the user. `true` when that changes the status.
    pub fn notified(&mut self, osc: &[u8]) -> bool {
        const ASKING: [&str; 7] = [
            "approv",
            "permission",
            "confirm",
            "question",
            "input",
            "waiting",
            "attention",
        ];
        let text = String::from_utf8_lossy(osc).to_lowercase();
        // `9;4` is a progress bar.
        let notice = (text.starts_with("9;") && !text.starts_with("9;4;"))
            || text.starts_with("777;notify;");
        if self.reports || !notice || !ASKING.iter().any(|word| text.contains(word)) {
            return false;
        }
        self.stretch = None;
        std::mem::replace(&mut self.status, Status::NeedsYou) != Status::NeedsYou
    }
}

/// The settings file that makes Claude Code run `program` at every event used
/// above. It is added to the user's own settings and changes none of them.
pub fn settings(program: &Path) -> Value {
    let hook = if cfg!(windows) {
        json!({ "type": "command", "command": program, "args": ["--hook"], "timeout": 5 })
    } else {
        let quoted = program.to_string_lossy().replace('\'', r"'\''");
        json!({ "type": "command", "command": format!("'{quoted}' --hook"), "timeout": 5 })
    };
    let mut hooks = serde_json::Map::new();
    for event in [
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PermissionRequest",
        "PostToolUse",
        "PostToolUseFailure",
        "Stop",
        "StopFailure",
        "Interrupt",
    ] {
        let mut entry = json!({ "hooks": [hook] });
        if event == "PreToolUse" {
            entry["matcher"] = "AskUserQuestion|ExitPlanMode".into();
        }
        hooks.insert(event.into(), json!([entry]));
    }
    json!({ "hooks": hooks })
}

/// Reads one message of the core. `None` once it has gone.
pub fn read_message(core: &mut impl Read) -> Option<Value> {
    let mut head = [0; 5];
    core.read_exact(&mut head).ok()?;
    let length = u32::from_le_bytes([head[0], head[1], head[2], head[3]]) as usize;
    let mut body = vec![0; length.checked_sub(1)?];
    core.read_exact(&mut body).ok()?;
    serde_json::from_slice(&body).ok()
}

/// Sends one request to the running core and returns its answer.
fn ask(method: &str, params: &Value) -> Option<Value> {
    let socket = PathBuf::from(std::env::var_os("SKANDA_SOCKET")?);
    let mut core = os::connect(&socket).ok()?;
    core.write_all(&json_frame(
        &json!({ "id": 0, "method": "hello", "params": { "protocol": 1 } }),
    ))
    .ok()?;
    core.write_all(&json_frame(
        &json!({ "id": 1, "method": method, "params": params }),
    ))
    .ok()?;
    loop {
        let message = read_message(&mut core)?;
        if message["id"] == 1 {
            return message.get("result").cloned();
        }
    }
}

/// `core --hook`: tells the core what Claude Code just did. It prints nothing
/// and never fails, so that the agent is not disturbed. What the user typed
/// stays here.
pub fn hook() {
    let mut text = Vec::new();
    let _ = io::stdin().take(64 << 20).read_to_end(&mut text);
    let (Ok(key), Ok(said)) = (
        std::env::var("SKANDA_CHAT"),
        serde_json::from_slice::<Value>(&text),
    ) else {
        return;
    };
    ask(
        "agent.report",
        &json!({
            "key": key, "event": said["hook_event_name"], "session": said["session_id"],
            "cwd": said["cwd"], "tool": said["tool_name"], "helper": !said["agent_id"].is_null(),
            "source": said["source"],
        }),
    );
}

/// `39046842-a3d3-448e-aa0c-a134776c070c`
fn is_id(word: &str) -> bool {
    word.len() == 36 && word.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// `core --place <agent> <its arguments>`: prints the folder the agent has to
/// run in when that is not the current one.
pub fn place(name: &str, args: &[String]) {
    // `claude mcp list` or `codex --version` is no agent at work.
    let word = |a: &String| !a.is_empty() && a.chars().all(|c| c.is_ascii_lowercase() || c == '-');
    let aside = args.first().is_some_and(|a| {
        (word(a) && !a.starts_with('-') && a != "resume")
            || ["--version", "-v", "-V", "--help", "-h"].contains(&a.as_str())
    });
    // An old conversation belongs to the folder it was held in, but Claude
    // Code finds one by its id from anywhere.
    let flags = ["--resume", "-r", "--continue", "-c", "resume"];
    let old = args.iter().enumerate().any(|(i, a)| {
        let id = args.get(i + 1).is_some_and(|id| is_id(id));
        flags.contains(&a.as_str()) && !(name == "claude" && id) || a.starts_with("--resume=")
    });
    let (Ok(key), Ok(cwd)) = (std::env::var("SKANDA_CHAT"), std::env::current_dir()) else {
        return;
    };
    if aside {
        return;
    }
    let cwd = std::env::var("PWD")
        .ok()
        .filter(|p| cfg!(unix) && Path::new(p).canonicalize().ok() == cwd.canonicalize().ok())
        .unwrap_or_else(|| cwd.to_string_lossy().into_owned());
    let answer = ask(
        "agent.place",
        &json!({ "key": key, "agent": name, "cwd": cwd, "old": old }),
    );
    if let Some(folder) = answer.as_ref().and_then(|a| a["folder"].as_str()) {
        println!("{folder}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_reports_what_it_does() {
        let mut a = Agent::new("claude");
        let mut after = |event: &str, tool: &str, helper| {
            a.event(event, tool, helper);
            a.status
        };
        assert_eq!(after("SessionStart", "", false), Status::Idle);
        assert_eq!(after("UserPromptSubmit", "", false), Status::Working);
        assert_eq!(after("PermissionRequest", "Bash", false), Status::NeedsYou);
        // Another tool that ran beside it.
        assert_eq!(after("PostToolUse", "Read", false), Status::NeedsYou);
        assert_eq!(after("PostToolUse", "Bash", false), Status::Working);
        assert_eq!(after("Stop", "", true), Status::Working);
        assert_eq!(after("Stop", "", false), Status::Finished);
        // A helper still at work after the end.
        assert_eq!(after("PostToolUse", "Bash", true), Status::Finished);
        assert_eq!(after("UserPromptSubmit", "", false), Status::Working);
        assert_eq!(after("Interrupt", "", false), Status::Idle);
    }

    #[test]
    fn an_answer_is_seen_at_once() {
        let mut a = Agent::new("claude");
        let now = Instant::now();
        a.event("PermissionRequest", "Bash", false);
        assert!(!a.input(b"\x1b[B", now));
        assert!(a.input(b"\r", now));
        assert_eq!(a.status, Status::Working);
        a.event("PreToolUse", "AskUserQuestion", false);
        assert!(!a.input(b"\r", now));
        a.event("Stop", "", false);
        assert!(a.input(b"h", now));
        assert_eq!(a.status, Status::Idle);
    }

    #[test]
    fn other_agents_are_followed_by_their_output() {
        let mut a = Agent::new("codex");
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        // The greeting is not work.
        (0..30).for_each(|i| assert!(!a.output(at(i * 100))));
        a.input(b"fix it\r", at(5000));
        assert!(!a.output(at(5100)));
        let changes = (0..30).filter(|i| a.output(at(5500 + i * 100))).count();
        assert_eq!((changes, a.status), (1, Status::Working));
        assert!(!a.tick(at(9000)));
        assert!(a.tick(at(13000)));
        assert_eq!(a.status, Status::Finished);
        assert!(!a.notified(b"9;4;1;50"));
        assert!(a.notified(b"9;Approval requested: rm"));
        assert_eq!(a.status, Status::NeedsYou);
    }

    #[test]
    fn only_a_plain_id_is_ever_typed_into_a_shell() {
        let id = "39046842-a3d3-448e-aa0c-a134776c070c";
        assert!(resume_command("claude", id).is_some());
        assert_eq!(resume_command("claude", "x; rm -rf ~"), None);
        assert_eq!(resume_command("codex", id), None);
    }
}

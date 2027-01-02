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

/// What takes a conversation of Claude Code over to another account. It reads
/// the file of the old one and goes on in a new file of its own: without the
/// last flag it would write into the folder of the old account.
pub fn carry_command(transcript: &str) -> Option<String> {
    let fine = Path::new(transcript).is_absolute() && transcript.ends_with(".jsonl");
    let quoted = quoted(transcript).filter(|_| fine)?;
    Some(format!("claude --resume {quoted} --fork-session"))
}

/// A path within quotes, for a line that is typed into a shell.
pub fn quoted(path: &str) -> Option<String> {
    // Nothing that ends the quotes, in any shell. Fish also reads `\`.
    let odd = |c: char| c == '\'' || c.is_control() || (cfg!(unix) && c == '\\');
    (!path.contains(odd)).then(|| format!("'{path}'"))
}

/// The id of the account whose folder a transcript is in. Empty for the normal one.
pub fn account_of(transcript: &str) -> &str {
    let mut parts = transcript.split(['/', '\\']);
    parts.find(|part| is_id(part)).unwrap_or_default()
}

/// Whether a failure is a usage limit. `rate_limit` is also what a server that
/// is busy for a moment gives, and only the text, which Claude Code documents,
/// tells them apart. So a text that is not known is "possible": the user is
/// asked, and nothing happens by itself.
fn limit(said: &Value) -> Option<&'static str> {
    if said["error"] != "rate_limit" {
        return None;
    }
    let text = said["last_assistant_message"].as_str().unwrap_or_default();
    if text.contains("not your usage limit") {
        return None;
    }
    let certain = text.starts_with("You've hit your ");
    Some(if certain { "certain" } else { "possible" })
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
    /// About how many letters stand in its input, not sent yet. Text put there
    /// now would go out as one message with them.
    pub draft: usize,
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
            draft: 0,
        }
    }

    /// Takes one of the events that `settings` asks for.
    pub fn event(&mut self, event: &str, tool: &str, helper: bool) {
        self.reports = true;
        if matches!(event, "SessionStart" | "UserPromptSubmit") {
            self.draft = 0;
        }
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
        // Keys that answer a question leave nothing behind.
        if self.status != Status::NeedsYou {
            self.draft = drafted(self.draft, data);
        }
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

/// What is left standing in the input of an agent after this was typed. Keys
/// that are not followed, such as Ctrl+W, leave it too high, which is safe.
fn drafted(before: usize, data: &[u8]) -> usize {
    let starts = |&c: &u8| (c >= b' ' && c != 0x7f && c & 0xc0 != 0x80) || c == b'\n';
    if let Some(pasted) = data.strip_prefix(b"\x1b[200~") {
        let pasted = pasted.strip_suffix(b"\x1b[201~").unwrap_or(pasted);
        return before + pasted.iter().filter(|c| starts(c)).count();
    }
    if data.first() == Some(&0x1b) {
        return before;
    }
    data.iter().fold(before, |left, c| match c {
        // Enter, Ctrl+C and Ctrl+U.
        b'\r' | 3 | 0x15 => 0,
        8 | 0x7f => left.saturating_sub(1),
        c => left + usize::from(starts(c)),
    })
}

/// The settings file that makes Claude Code run `program` at every event used
/// above, and use the tools in `allowed` without a question of its own. It is
/// added to the user's own settings and changes none of them.
pub fn settings(program: &Path, allowed: &[String]) -> Value {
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
    let mut settings = json!({ "hooks": hooks });
    if !allowed.is_empty() {
        settings["permissions"] = json!({ "allow": allowed });
    }
    settings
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
/// stays here, and so does what it answered, except that of a worker, which its
/// Orchestrator may read.
pub fn hook() {
    let mut text = Vec::new();
    let _ = io::stdin().take(64 << 20).read_to_end(&mut text);
    let (Ok(key), Ok(said)) = (
        std::env::var("SKANDA_CHAT"),
        serde_json::from_slice::<Value>(&text),
    ) else {
        return;
    };
    let mut report = json!({
        "key": key, "event": said["hook_event_name"], "session": said["session_id"],
        "cwd": said["cwd"], "tool": said["tool_name"], "helper": !said["agent_id"].is_null(),
        "source": said["source"], "transcript": said["transcript_path"], "limit": limit(&said),
    });
    if std::env::var("SKANDA_ROLE").is_ok_and(|role| role == "worker")
        && let Some(answer) = said["last_assistant_message"].as_str()
    {
        report["answer"] = shortened(answer).into();
    }
    ask("agent.report", &report);
}

/// More than an agent takes from one tool without complaint is of no use.
const ANSWER_LIMIT: usize = 30_000;

fn shortened(answer: &str) -> String {
    match answer.char_indices().nth(ANSWER_LIMIT) {
        Some((end, _)) => format!("{}\n[Cut short by Skanda]", &answer[..end]),
        None => answer.to_owned(),
    }
}

/// `39046842-a3d3-448e-aa0c-a134776c070c`
fn is_id(word: &str) -> bool {
    word.len() == 36 && word.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// `core --place <agent> <its arguments>`: prints the folder the agent has to
/// run in when that is not the current one, and on a second line the variable of
/// its account as `NAME=folder`, when it has one.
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
    let folder = if aside {
        None
    } else {
        work_folder(&key, name, &cwd, old)
    };
    let account = ask(
        "agent.account",
        &json!({ "key": key, "agent": name, "aside": aside }),
    );
    // An older core that still runs knows no accounts.
    let account = account.as_ref().and_then(|a| {
        let (variable, folder) = (a["variable"].as_str()?, a["folder"].as_str()?);
        Some(format!("{variable}={folder}"))
    });
    if folder.is_some() || account.is_some() {
        println!("{}", folder.unwrap_or_default());
    }
    if let Some(account) = account {
        println!("{account}");
    }
}

fn work_folder(key: &str, name: &str, cwd: &Path, old: bool) -> Option<String> {
    let cwd = std::env::var("PWD")
        .ok()
        .filter(|p| cfg!(unix) && Path::new(p).canonicalize().ok() == cwd.canonicalize().ok())
        .unwrap_or_else(|| cwd.to_string_lossy().into_owned());
    let answer = ask(
        "agent.place",
        &json!({ "key": key, "agent": name, "cwd": cwd, "old": old }),
    );
    answer?["folder"].as_str().map(str::to_owned)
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
    fn an_unsent_message_is_noticed() {
        let all = |parts: &[&str]| parts.iter().fold(0, |d, p| drafted(d, p.as_bytes()));
        assert_eq!(all(&["h", "é", "\x1b[D", "\x1b[I"]), 2);
        assert_eq!(all(&["h", "i", "\x7f", "\x7f", "\x7f"]), 0);
        assert_eq!(all(&["fix it", "\r"]), 0);
        assert_eq!(all(&["fix it", "\n", "\x03"]), 0);
        // Enter within a paste sends nothing.
        assert_eq!(all(&["\x1b[200~a\rb\x1b[201~"]), 2);
    }

    #[test]
    fn a_long_answer_is_cut_between_letters() {
        assert_eq!(shortened("é"), "é");
        let long = shortened(&"é".repeat(ANSWER_LIMIT + 1));
        assert!(long.starts_with('é') && long.ends_with("é\n[Cut short by Skanda]"));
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

    #[test]
    #[cfg(unix)]
    fn a_path_is_typed_only_within_its_quotes() {
        let carried = carry_command("/a b/$(x)/1.jsonl");
        let line = "claude --resume '/a b/$(x)/1.jsonl' --fork-session";
        assert_eq!(carried.as_deref(), Some(line));
        for odd in [
            "/a'b/1.jsonl",
            "/a\n/1.jsonl",
            "/a\\/1.jsonl",
            "a/1.jsonl",
            "/a/1",
        ] {
            assert_eq!(carry_command(odd), None);
        }
    }

    #[test]
    fn a_transcript_tells_its_account() {
        let id = "39046842-a3d3-448e-aa0c-a134776c070c";
        let file = format!("/data/accounts/{id}/projects/-home/11111111.jsonl");
        assert_eq!(account_of(&file), id);
        assert_eq!(
            account_of(&format!(r"C:\data\accounts\{id}\projects\x\1.jsonl")),
            id
        );
        assert_eq!(
            account_of(&format!("/home/.claude/projects/-home/{id}.jsonl")),
            ""
        );
    }

    #[test]
    fn only_the_documented_words_make_a_limit_certain() {
        let limit = |error: &str, text: &str| {
            limit(&json!({ "error": error, "last_assistant_message": text }))
        };
        let words = "You've hit your session limit · resets 3:45pm";
        assert_eq!(limit("rate_limit", words), Some("certain"));
        let words = "API Error: Request rejected (429) · slow down";
        assert_eq!(limit("rate_limit", words), Some("possible"));
        let words = "API Error: Server is temporarily limiting requests (not your usage limit)";
        assert_eq!(limit("rate_limit", words), None);
        assert_eq!(limit("server_error", "You've hit your head"), None);
    }
}

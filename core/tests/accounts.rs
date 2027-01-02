//! Several accounts with Claude Code and Codex, with stand-ins for both that
//! say which folder they were given.
#![cfg(unix)]

mod common;

use common::{Core, Dir, Window, contains, shell};
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

const LIMIT_WORDS: &str = "You've hit your session limit · resets 3:45pm";

/// The one for Claude Code takes lines "event session kind words", reports them
/// as its hook does, and keeps its conversations in the folder of its account.
fn stand_ins(dir: &Dir) {
    let claude = r#"#!/bin/sh
echo "account:${CLAUDE_CONFIG_DIR-none}:"
[ "$4" = mcp ] && exit
hook=$(sed 's/.*"command":"\([^"]*\)".*/\1/' "$2")
echo "args:$4:$5:$6:"
base=${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/app
mkdir -p "$base"
report() {
  echo "$1" >>"$base/$2.jsonl"
  printf '{"hook_event_name":"%s","session_id":"%s","cwd":"%s","source":"%s","error":"%s","prompt":"hush-1","error_details":"hush-2","last_assistant_message":"%s","transcript_path":"%s"}' \
    "$1" "$2" "$PWD" "$3" "$3" "$4" "$base/$2.jsonl" | sh -c "$hook"
}
[ "$SKANDA_ROLE" ] && report SessionStart 99-zz
while read -r event session kind words; do
  [ "$event" = quit ] && exit
  report "$event" "$session" "$kind" "$words"
done
"#;
    let codex = "#!/bin/sh\necho \"codex:${CODEX_HOME-none}:$1:\"\n";
    let bin = dir.folder("bin");
    for (name, script) in [("claude", claude), ("codex", codex)] {
        let file = format!("{bin}/{name}");
        std::fs::write(&file, script).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let path = format!("skip_global_compinit=1\nPATH='{bin}':$PATH\n");
    for name in [".bashrc", ".bash_profile", ".zshenv", ".zprofile"] {
        std::fs::write(format!("{}/{name}", dir.home()), &path).unwrap();
    }
    std::fs::write(format!("{}/.zshrc", dir.home()), "").unwrap();
}

/// bash, and Zsh where it is installed.
fn shells() -> Vec<String> {
    let zsh = Path::new("/bin/zsh").exists();
    let zsh = zsh.then(|| "/bin/zsh".to_owned());
    std::iter::once(shell()).chain(zsh).collect()
}

/// Adds an account and returns its id and folder.
fn account(w: &mut Window, agent: &str, name: &str) -> (String, String) {
    let account = w.ok("account.add", json!({"agent": agent, "name": name}));
    let part = |name: &str| account[name].as_str().unwrap().to_owned();
    (part("id"), part("folder"))
}

fn choose(w: &mut Window, agent: &str, id: &str) {
    w.ok("account.choose", json!({"agent": agent, "account": id}));
}

/// Wide enough for a path on one line.
fn attach(w: &mut Window, chat: &Value) -> u64 {
    let id = chat["id"].as_u64().unwrap();
    let params = json!({"chat": id, "cols": 400, "rows": 24});
    w.ok("chat.attach", params);
    id
}

fn new_chat(w: &mut Window, folder: &str) -> u64 {
    let params = json!({"folder": folder, "cols": 400, "rows": 24});
    let chat = w.ok("chat.create", params);
    let id = attach(w, &chat);
    w.prompts(id, 1);
    id
}

/// Opens the newest chat of the history again.
fn reopen(w: &mut Window, folder: &str) -> u64 {
    let key = w.history(folder)[0]["key"].clone();
    let params = json!({"key": key, "cols": 400, "rows": 24});
    let chat = w.ok("history.open", params);
    attach(w, &chat)
}

/// Starts Claude Code in a new chat, and says something in it.
fn start(w: &mut Window, folder: &str, account: &str, session: &str) -> u64 {
    let chat = new_chat(w, folder);
    w.input(chat, "claude\r");
    w.saw(chat, &format!("account:{account}:"));
    w.saw(chat, "args::");
    say(w, chat, session);
    chat
}

fn say(w: &mut Window, chat: u64, session: &str) {
    w.input(chat, &format!("UserPromptSubmit {session}\r"));
    w.field(chat, "status", json!("working"));
}

fn leave(w: &mut Window, chat: u64) {
    w.input(chat, "quit\r");
    w.field(chat, "agent", Value::Null);
    w.output.remove(&chat);
}

fn hit_limit(w: &mut Window, chat: u64, session: &str) {
    let line = format!("StopFailure {session} rate_limit {LIMIT_WORDS}\r");
    w.input(chat, &line);
}

#[test]
fn an_account_is_a_private_folder_that_is_never_deleted() {
    let dir = Dir::new();
    let core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let none = json!({"list": [], "chosen": {"claude": "", "codex": ""}, "switch": false});
    assert_eq!(w.ok("state.get", json!({}))["accounts"], none);
    let (work, folder) = account(&mut w, "claude", " Work ");
    let (other, _) = account(&mut w, "codex", "Other");
    for path in [Path::new(&folder), &dir.data().join("accounts")] {
        let mode = std::fs::metadata(path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700, "{path:?}");
    }
    let mut refused = |method: &str, params: Value, code: &str| {
        assert_eq!(w.call(method, params), Err(code.into()), "{method}");
    };
    let strange = json!({"agent": "aider", "name": "x"});
    refused("account.add", strange, "invalid_params");
    // An account is only for its own agent.
    let wrong = json!({"agent": "claude", "account": other});
    refused("account.choose", wrong, "not_found");
    let gone = json!({"id": "x", "name": "y"});
    refused("account.rename", gone, "not_found");
    w.ok("account.rename", json!({"id": work, "name": "Firm"}));
    choose(&mut w, "claude", &work);
    w.ok("account.switch", json!({"on": true}));

    drop((w, core));
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let state = w.ok("state.get", json!({}))["accounts"].clone();
    assert_eq!(state["list"][0]["name"], "Firm");
    assert_eq!(state["chosen"], json!({"claude": work, "codex": ""}));
    assert_eq!(state["switch"], true);

    let kept = format!("{folder}/conversation");
    std::fs::write(&kept, "words").unwrap();
    w.ok("account.remove", json!({"id": work}));
    let state = w.ok("state.get", json!({}))["accounts"].clone();
    assert_eq!(state["list"].as_array().unwrap().len(), 1);
    assert_eq!(state["chosen"]["claude"], "");
    assert_eq!(w.events.last().unwrap()["event"], "accounts.updated");
    assert_eq!(std::fs::read_to_string(kept).unwrap(), "words");
}

#[test]
fn two_accounts_work_side_by_side() {
    for shell in shells() {
        let dir = Dir::new();
        stand_ins(&dir);
        let folder = dir.folder("app");
        let _core = Core::start(&dir, &shell);
        let mut w = Window::new(&dir);
        let (work, work_folder) = account(&mut w, "claude", "Work");
        let (codex, codex_folder) = account(&mut w, "codex", "Mine");

        // Nothing is chosen: the shell decides, as without Skanda.
        let normal = start(&mut w, &folder, "none", "11-aa");
        choose(&mut w, "claude", &work);
        choose(&mut w, "codex", &codex);
        let second = start(&mut w, &folder, &work_folder, "22-bb");
        for (chat, id) in [(normal, ""), (second, &*work)] {
            w.field(chat, "status", json!("working"));
            w.field(chat, "accounts", json!({"claude": id}));
        }
        // The first one keeps its own, also for its next start.
        leave(&mut w, normal);
        w.input(normal, "claude\r");
        w.saw(normal, "account:none:");
        leave(&mut w, normal);
        // A variable of the user's own is what "normal" means for them.
        w.input(normal, "export CLAUDE_CONFIG_DIR=/own\r");
        w.input(normal, "claude mcp list\r");
        w.saw(normal, "account:/own:");

        // What signs in and sets up is for the account too, and the variable
        // stays out of the shell itself.
        let third = new_chat(&mut w, &folder);
        w.input(third, "claude mcp list\r");
        w.saw(third, &format!("account:{work_folder}:"));
        w.input(third, "codex login\r");
        w.saw(third, &format!("codex:{codex_folder}:login:"));
        w.input(third, "echo left:$CLAUDE_CONFIG_DIR$CODEX_HOME:\r");
        w.saw(third, "left::");
        assert_eq!(w.chats[&third]["accounts"], json!({}));
        // Another account for this chat alone.
        let only = json!({"chat": third, "agent": "codex", "account": ""});
        w.ok("chat.setAccount", only);
        w.input(third, "codex\r");
        w.saw(third, "codex:none::");
    }
}

#[test]
fn a_conversation_comes_back_with_the_account_it_ran_with() {
    let dir = Dir::new();
    stand_ins(&dir);
    let folder = dir.folder("app");
    let core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let (work, work_folder) = account(&mut w, "claude", "Work");
    choose(&mut w, "claude", &work);
    start(&mut w, &folder, &work_folder, "22-bb");
    // Also when the account is off the list and another one is chosen.
    w.ok("account.remove", json!({"id": work}));
    drop((w, core));
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let state = w.ok("state.get", json!({}));
    let mut chat = attach(&mut w, &state["chats"][0]);
    for last in [false, true] {
        w.saw(chat, &format!("account:{work_folder}:"));
        w.saw(chat, "args:--resume:22-bb:");
        if !last {
            w.ok("chat.close", json!({"chat": chat, "force": true}));
            chat = reopen(&mut w, &folder);
        }
    }
}

#[test]
fn a_new_account_is_signed_in_to_in_a_chat() {
    let dir = Dir::new();
    stand_ins(&dir);
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    for (agent, says) in [("claude", "account"), ("codex", "codex")] {
        let (id, folder) = account(&mut w, agent, "Work");
        // A folder the user has deleted is made again: Codex needs one.
        std::fs::remove_dir(&folder).unwrap();
        let params = json!({"id": id, "cols": 400, "rows": 24});
        let chat = w.ok("account.open", params);
        assert_eq!(chat["title"], "Work");
        let chat = attach(&mut w, &chat);
        w.saw(chat, &format!("{says}:{folder}:"));
        assert!(Path::new(&folder).is_dir());
        // Another one for the next start does not touch the one that runs.
        w.field(chat, "account", json!(id));
        let next = json!({"chat": chat, "agent": agent, "account": ""});
        let next = w.ok("chat.setAccount", next)["chat"].clone();
        assert_eq!(next["account"], json!(id));
        assert_eq!(next["accounts"][agent], "");
    }
}

#[test]
fn after_a_limit_the_user_is_asked_and_the_conversation_goes_on() {
    for shell in shells() {
        let dir = Dir::new();
        stand_ins(&dir);
        let folder = dir.folder("app");
        let mut command = common::command(&dir, &shell);
        let log = dir.0.join("log");
        command.stderr(std::fs::File::create(&log).unwrap());
        let _core = Core::spawn(&dir, command);
        let mut w = Window::new(&dir);
        let (work, work_folder) = account(&mut w, "claude", "Work");
        std::fs::write(format!("{work_folder}/.credentials.json"), "hush-3").unwrap();
        let chat = start(&mut w, &folder, "none", "11-aa");

        // Another failure is no limit.
        w.input(chat, "StopFailure 11-aa server_error no\r");
        w.field(chat, "status", json!("needs_you"));
        assert_eq!(w.chats[&chat]["limited"], false);
        hit_limit(&mut w, chat, "11-aa");
        w.field(chat, "limited", json!(true));
        // Work that goes on, as after the wait of Claude Code itself.
        say(&mut w, chat, "11-aa");
        w.field(chat, "limited", json!(false));
        let now = json!({"chat": chat, "agent": "claude", "account": work, "resume": true});
        let busy = w.call("chat.setAccount", now.clone());
        assert_eq!(busy, Err("busy".into()));
        hit_limit(&mut w, chat, "11-aa");
        w.field(chat, "limited", json!(true));
        // Nothing has happened by itself: the same one is still there.
        let old = format!("{}/.claude/projects/app/11-aa.jsonl", dir.home());
        let before = std::fs::read(&old).unwrap();

        assert_eq!(w.ok("chat.setAccount", now)["ended"], true);
        w.saw(chat, &format!("account:{work_folder}:"));
        w.saw(chat, &format!("args:--resume:{old}:--fork-session:"));
        w.field(chat, "limited", json!(false));
        w.input(chat, "SessionStart 33-cc fork\r");
        say(&mut w, chat, "33-cc");
        assert_eq!(std::fs::read(&old).unwrap(), before);

        // From here on it belongs to the new account.
        w.ok("chat.close", json!({"chat": chat, "force": true}));
        let chat = reopen(&mut w, &folder);
        w.saw(chat, &format!("account:{work_folder}:"));
        w.saw(chat, "args:--resume:33-cc::");

        // Left, and with the normal account again.
        leave(&mut w, chat);
        let back = json!({"chat": chat, "agent": "claude", "account": "", "resume": true});
        w.ok("chat.setAccount", back);
        w.saw(chat, "account:none:");
        let new = format!("{work_folder}/projects/app/33-cc.jsonl");
        w.saw(chat, &format!("args:--resume:{new}:--fork-session:"));

        // No words and no sign-in have gone anywhere.
        let mut kept = std::fs::read(&log).unwrap();
        for file in std::fs::read_dir(dir.data()).unwrap() {
            let file = file.unwrap().path();
            if file.is_file() {
                kept.extend(std::fs::read(file).unwrap());
            }
        }
        kept.extend(json!(w.events).to_string().into_bytes());
        assert!(contains(&kept, &work));
        for secret in ["hush-1", "hush-2", "hush-3", "hit your"] {
            assert!(!contains(&kept, secret), "{secret}");
        }
    }
}

#[test]
fn only_when_allowed_and_certain_another_account_takes_over() {
    let dir = Dir::new();
    stand_ins(&dir);
    let folder = dir.folder("app");
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let (_, work_folder) = account(&mut w, "claude", "Work");
    account(&mut w, "codex", "Not for Claude Code");
    w.ok("account.switch", json!({"on": true}));
    let switched = |w: &Window| {
        let all = w.events.iter();
        all.filter(|e| e["event"] == "account.switched").count()
    };
    let chat = start(&mut w, &folder, "none", "11-aa");
    // Perhaps only a server in a hurry: the user decides.
    w.input(chat, "StopFailure 11-aa rate_limit slow down\r");
    w.field(chat, "limited", json!(true));
    say(&mut w, chat, "11-aa");
    w.input(chat, "Stop 11-aa\r");
    w.field(chat, "status", json!("finished"));
    assert_eq!(switched(&w), 0);

    hit_limit(&mut w, chat, "11-aa");
    w.saw(chat, &format!("account:{work_folder}:"));
    w.until("the news of it", |w| switched(w) == 1);
    w.input(chat, "SessionStart 22-bb fork\r");
    say(&mut w, chat, "22-bb");
    // Both have hit their limit now, so it does not go round in circles.
    hit_limit(&mut w, chat, "22-bb");
    w.field(chat, "limited", json!(true));
    std::thread::sleep(Duration::from_millis(1500));
    w.ok("state.get", json!({}));
    assert_eq!(switched(&w), 1);
    assert_eq!(w.chats[&chat]["limited"], true);
}

#[test]
fn a_worker_has_the_account_of_its_orchestrator() {
    let dir = Dir::new();
    stand_ins(&dir);
    let folder = dir.folder("app");
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let (work, work_folder) = account(&mut w, "claude", "Work");
    choose(&mut w, "claude", &work);
    let params = json!({"folder": folder, "cols": 400, "rows": 24});
    let lead = w.ok("orchestrator.start", params);
    let key = lead["key"].as_str().unwrap().to_owned();
    let lead = attach(&mut w, &lead);
    w.saw(lead, &format!("account:{work_folder}:"));
    w.field(lead, "status", json!("idle"));
    // Another choice for new chats is not for its workers.
    choose(&mut w, "claude", "");

    let call = json!({"key": key, "tool": "start_worker",
        "arguments": {"name": "A part", "task": "do it"}});
    w.ok("tool.call", call);
    let of_lead = |c: &Value| c["parent"] == *key;
    w.until("the worker", |w| w.chats.values().any(of_lead));
    let worker = w.chats.values().find(|c| of_lead(c)).unwrap().clone();
    assert_eq!(worker["accounts"], json!({"claude": work}));
    let worker = attach(&mut w, &worker);
    w.saw(worker, &format!("account:{work_folder}:"));
}

/// After an update the older core still runs, and knows no accounts.
#[test]
fn an_older_core_gives_no_account_and_the_agent_still_starts() {
    let dir = Dir::new();
    let socket = dir.0.join("old.sock");
    let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            while let Some(asked) = read_frame(&mut stream) {
                let answer = match asked["method"].as_str().unwrap() {
                    "hello" => json!({"id": asked["id"], "result": {}}),
                    "agent.place" => json!({"id": asked["id"], "result": {"folder": "/copy"}}),
                    _ => json!({"id": asked["id"], "error": {"code": "unknown_method"}}),
                };
                let bytes = common::frame(0, answer.to_string().as_bytes());
                if stream.write_all(&bytes).is_err() {
                    break;
                }
            }
        }
    });
    let place = |args: &[&str]| {
        let mut core = Command::new(env!("CARGO_BIN_EXE_core"));
        core.arg("--place").args(args).env("SKANDA_SOCKET", &socket);
        let out = core.env("SKANDA_CHAT", "x").output().unwrap();
        String::from_utf8(out.stdout).unwrap()
    };
    assert_eq!(place(&["claude"]), "/copy\n");
    assert_eq!(place(&["claude", "mcp", "list"]), "");
}

fn read_frame(stream: &mut impl Read) -> Option<Value> {
    let mut head = [0; 5];
    stream.read_exact(&mut head).ok()?;
    let length = u32::from_le_bytes(head[..4].try_into().unwrap()) as usize;
    let mut body = vec![0; length - 1];
    stream.read_exact(&mut body).ok()?;
    serde_json::from_slice(&body).ok()
}

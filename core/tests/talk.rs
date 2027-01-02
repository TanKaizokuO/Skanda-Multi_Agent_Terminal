//! A chat shown as a talk, with a stand-in for Claude Code that speaks its
//! structured form on pipes and takes plain lines in a terminal.
#![cfg(unix)]

mod common;

use common::{Core, Dir, Window, command, shell};
use serde_json::{Value, json};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;

/// In both forms every message is kept as Claude Code keeps it, and two of them
/// for one chat at the same time leave a mark in the file `clash`.
const CLAUDE: &str = r#"#!/bin/sh
hook=$(sed 's/.*"command":"\([^"]*\)".*/\1/' "$2")
base=${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/app
mkdir -p "$base"
id=$SKANDA_CHAT source=startup n=0
[ "$4" = --resume ] && source=resume && case $5 in
  /*) id=22222222-2222-4222-8222-222222222222 source=fork; cp "$5" "$base/$id.jsonl" ;;
  *) id=$5 ;;
esac
file=$base/$id.jsonl
mkdir "$HOME/lock-$SKANDA_CHAT" 2>/dev/null || echo twice >>"$HOME/clash"
trap 'rmdir "$HOME/lock-$SKANDA_CHAT"' EXIT
trap 'exit 129' HUP
report() {
  printf '{"hook_event_name":"%s","session_id":"%s","cwd":"%s","source":"%s","transcript_path":"%s","tool_name":"%s","prompt":"x"}' \
    "$1" "$id" "$PWD" "$source" "$file" "$2" | sh -c "$hook"
}
keep() {
  printf '{"type":"%s","message":{"id":"k","content":[{"type":"text","text":"%s"}]}}\n' "$1" "$2" >>"$file"
}
say() { printf '%s\n' "$1"; }
report SessionStart

case " $* " in *' --print '*) ;; *)
  echo "terminal:$source:"
  [ -f "$file" ] && sed 's/.*"text":"\([^"]*\)".*/kept:\1:/' "$file"
  while read -r words; do
    [ "$words" = quit ] && exit
    [ "$words" = stubborn ] && trap '' HUP && echo deaf
    report UserPromptSubmit
    [ "$words" = busy ] && read -r words
    keep user "$words"
    keep assistant "heard $words"
    report Stop
  done
  exit ;;
esac

delta() {
  say '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"'"$1"'"}}}'
}
begin() {
  n=$((n + 1))
  say '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_start","message":{"id":"m'$n'"}}}'
}
block() {
  say '{"type":"assistant","parent_tool_use_id":null,"message":{"id":"m'$n'","content":['"$1"']}}'
}
tell() {
  begin
  delta "${1%% *}"
  delta " ${1#* }"
  block '{"type":"text","text":"'"$1"'"}'
  keep assistant "$1"
}
finish() {
  say '{"type":"result","subtype":"success","is_error":false,"result":"'"$1"'"}'
  report Stop
}
ask() {
  asked=$n
  report PermissionRequest "$1"
  say '{"type":"control_request","request_id":"r'$n'","request":{"subtype":"can_use_tool","tool_name":"'"$1"'","input":'"$2"',"tool_use_id":"t'$n'"}}'
}
echo "talk:$source:${CLAUDE_CONFIG_DIR-none}:" >/dev/tty
while read -r line; do
  case $line in
    *'"subtype":"initialize"'*)
      say '{"type":"control_response","response":{"subtype":"success","request_id":"skanda-start","response":{}}}' ;;
    *'"subtype":"interrupt"'*)
      say '{"type":"result","subtype":"error_during_execution","is_error":true}' ;;
    *'"behavior":"deny"'*)
      tell "refused: $(say "$line" | sed 's/.*"message":"\([^"]*\)".*/\1/')"
      finish no ;;
    *'"answers":'*)
      tell "answered $(say "$line" | sed 's/.*"Which way?":"\([^"]*\)".*/\1/')"
      finish yes ;;
    *'"behavior":"allow"'*)
      sh -c "$(say "$line" | sed 's/.*"command":"\([^"]*\)".*/\1/')"
      say '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t'$asked'","content":"ran it"}]}}'
      tell "allowed it"
      finish yes ;;
    *'"type":"user"'*)
      words=$(say "$line" | sed 's/.*"text":"\([^"]*\)".*/\1/')
      report UserPromptSubmit
      keep user "$words"
      case $words in
        'run '*)
          begin
          block '{"type":"tool_use","id":"t'$n'","name":"Bash","input":{"command":"'"${words#run }"'"}}'
          ask Bash '{"command":"'"${words#run }"'"}' ;;
        question)
          begin
          ask AskUserQuestion '{"questions":[{"question":"Which way?","header":"Way","options":[{"label":"Left","description":"l"},{"label":"Right","description":"r"}],"multiSelect":false}]}' ;;
        hang) begin; delta "half a" ;;
        die) begin; delta "half a"; exit 3 ;;
        odd)
          say '{"type":"moonrise","text":"hush-moon"}'
          say 'this is { no JSON hush-line'
          head -c 18000000 /dev/zero | tr '\0' x
          echo
          say '{"type":"system","subtype":"tide"}'
          tell "still here"
          finish yes ;;
        flood)
          # Not by the shell: the one of macOS needs many seconds for this much.
          awk 'BEGIN {
            big = "x"
            while (length(big) < 60000) big = big big
            big = substr(big, 1, 60000)
            for (i = 1; i <= 400; i++) {
              print "{\"type\":\"stream_event\",\"parent_tool_use_id\":null,\"event\":{\"type\":\"message_start\",\"message\":{\"id\":\"f" i "\"}}}"
              print "{\"type\":\"assistant\",\"parent_tool_use_id\":null,\"message\":{\"id\":\"f" i "\",\"content\":[{\"type\":\"text\",\"text\":\"" big "\"}]}}"
            }
          }'
          tell "the end"
          finish yes ;;
        *) tell "heard $words"; finish yes ;;
      esac ;;
  esac
done
"#;

fn stand_in(dir: &Dir) {
    let bin = dir.folder("bin");
    let file = format!("{bin}/claude");
    std::fs::write(&file, CLAUDE).unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    let path = format!("skip_global_compinit=1\nPATH='{bin}':$PATH\n");
    for name in [".bashrc", ".bash_profile", ".zshenv", ".zprofile"] {
        std::fs::write(format!("{}/{name}", dir.home()), &path).unwrap();
    }
    std::fs::write(format!("{}/.zshrc", dir.home()), "").unwrap();
    let fish = dir.folder(".config/fish");
    let path = format!("set -x PATH '{bin}' $PATH\n");
    std::fs::write(format!("{fish}/config.fish"), path).unwrap();
}

fn set_view(w: &mut Window, chat: u64, view: &str) -> Result<Value, String> {
    w.call("chat.setView", json!({"chat": chat, "view": view}))
}

/// A chat with Claude Code in its terminal, after one message.
fn started(w: &mut Window, folder: &str, words: &str) -> u64 {
    let chat = w.chat(folder);
    w.prompts(chat, 1);
    w.input(chat, "claude\r");
    w.saw(chat, "terminal:startup:");
    w.input(chat, &format!("{words}\r"));
    w.field(chat, "status", json!("finished"));
    chat
}

/// A talk as a window holds it: what it got at first, and the events since.
struct Talk {
    chat: u64,
    first: Value,
    since: usize,
}

impl Talk {
    fn attach(w: &mut Window, chat: u64) -> Self {
        let first = w.ok("talk.attach", json!({"chat": chat}));
        // Those that came before the answer are in it.
        let since = w.events.len();
        Self { chat, first, since }
    }

    /// The state, its reason, and the items.
    fn now(&self, w: &Window) -> (String, Option<String>, Vec<Value>) {
        let mut state = self.first.clone();
        let mut items = self.first["items"].as_array().unwrap().clone();
        for e in &w.events[self.since..] {
            let data = &e["data"];
            if data["chat"] != self.chat {
                continue;
            }
            match e["event"].as_str().unwrap() {
                "talk.reset" => {
                    state = data.clone();
                    items = data["items"].as_array().unwrap().clone();
                }
                "talk.state" => {
                    state["state"] = data["state"].clone();
                    state["why"] = data["why"].clone();
                }
                "talk.item" => match items.iter().position(|i| i["n"] == data["item"]["n"]) {
                    Some(at) => items[at] = data["item"].clone(),
                    None => items.push(data["item"].clone()),
                },
                "talk.text" => {
                    let item = items.iter_mut().find(|i| i["n"] == data["n"]).unwrap();
                    let text = item["text"].as_str().unwrap();
                    item["text"] = format!("{text}{}", data["text"].as_str().unwrap()).into();
                }
                _ => {}
            }
        }
        let word = |name: &str| state[name].as_str().map(str::to_owned);
        (word("state").unwrap(), word("why"), items)
    }

    fn state(&self, w: &mut Window, state: &str) -> Option<String> {
        w.until(&format!("a talk that is {state}"), |w| {
            self.now(w).0 == state
        });
        self.now(w).1
    }

    fn until(&self, w: &mut Window, what: &str, done: impl Fn(&Value) -> bool) -> Value {
        w.until(what, |w| self.now(w).2.iter().any(&done));
        self.now(w).2.into_iter().rfind(done).unwrap()
    }

    fn saw(&self, w: &mut Window, text: &str) -> Value {
        self.until(w, text, |i| i["text"] == text && i["open"] != true)
    }

    fn texts(&self, w: &Window, kinds: &[&str]) -> Vec<String> {
        let items = self.now(w).2.into_iter();
        let items = items.filter(|i| kinds.contains(&i["kind"].as_str().unwrap()));
        items.map(|i| i["text"].as_str().unwrap().into()).collect()
    }

    fn send(&self, w: &mut Window, text: &str) {
        w.ok("talk.send", json!({"chat": self.chat, "text": text}));
    }

    fn waiting(&self, w: &mut Window) -> Value {
        self.until(w, "a request", |i| i["state"] == "waiting")
    }

    fn answer(&self, w: &mut Window, ask: &Value, rest: Value) -> Result<Value, String> {
        let mut p = json!({"chat": self.chat, "request": ask["request"]});
        p.as_object_mut()
            .unwrap()
            .extend(rest.as_object().unwrap().clone());
        w.call("talk.answer", p)
    }
}

/// A chat with a first message that is shown as a talk now.
fn talking(w: &mut Window, folder: &str) -> Talk {
    let chat = started(w, folder, "first");
    set_view(w, chat, "talk").unwrap();
    let talk = Talk::attach(w, chat);
    talk.state(w, "open");
    talk
}

#[test]
fn a_conversation_goes_to_a_talk_and_back_with_nothing_lost() {
    there_and_back(&shell());
    for other in ["/bin/zsh", "/usr/bin/fish"] {
        if Path::new(other).exists() {
            there_and_back(other);
        }
    }
}

fn there_and_back(shell: &str) {
    let dir = Dir::new();
    stand_in(&dir);
    let _core = Core::start(&dir, shell);
    let mut w = Window::new(&dir);
    let chat = w.chat(&dir.folder("app"));
    w.prompts(chat, 1);
    assert_eq!(w.chats[&chat]["view"], "terminal");
    let no = Err::<Value, _>("no_conversation".to_owned());
    assert_eq!(set_view(&mut w, chat, "talk"), no);
    let none = w.call("talk.attach", json!({"chat": chat}));
    assert_eq!(none, Err("no_talk".into()));
    w.input(chat, "claude\r");
    w.saw(chat, "terminal:startup:");
    w.field(chat, "agent", json!("claude"));
    assert_eq!(set_view(&mut w, chat, "talk"), no);
    w.input(chat, "busy\r");
    w.field(chat, "status", json!("working"));
    assert_eq!(set_view(&mut w, chat, "talk"), Err("busy".into()));
    w.input(chat, "one\r");
    w.field(chat, "status", json!("finished"));
    w.input(chat, "half");
    w.field(chat, "status", json!("idle"));
    assert_eq!(set_view(&mut w, chat, "talk"), Err("draft".into()));
    w.input(chat, "\x15");

    assert_eq!(set_view(&mut w, chat, "talk").unwrap()["view"], "talk");
    assert_eq!(set_view(&mut w, chat, "terminal"), Err("busy".into()));
    let talk = Talk::attach(&mut w, chat);
    talk.state(&mut w, "open");
    assert_eq!(talk.texts(&w, &["user", "text"]), ["one", "heard one"]);
    // Keys for the terminal behind it do nothing.
    w.input(chat, "\u{3}quit\r");
    talk.send(&mut w, "two");
    talk.saw(&mut w, "heard two");
    w.field(chat, "status", json!("finished"));
    w.ok("chat.seen", json!({"chat": chat}));
    w.field(chat, "status", json!("idle"));

    w.output.clear();
    assert_eq!(
        set_view(&mut w, chat, "terminal").unwrap()["view"],
        "terminal"
    );
    w.saw(chat, "terminal:resume:");
    for text in ["one", "heard one", "two", "heard two"] {
        w.saw(chat, &format!("kept:{text}:"));
    }
    w.input(chat, "three\r");
    w.field(chat, "status", json!("finished"));
    set_view(&mut w, chat, "talk").unwrap();
    let talk = Talk::attach(&mut w, chat);
    talk.state(&mut w, "open");
    let all = [
        "one",
        "heard one",
        "two",
        "heard two",
        "three",
        "heard three",
    ];
    assert_eq!(talk.texts(&w, &["user", "text"]), all);
    assert!(!Path::new(&dir.home()).join("clash").exists());
}

#[test]
fn nothing_runs_before_the_answer_and_one_answer_counts() {
    let dir = Dir::new();
    stand_in(&dir);
    let folder = dir.folder("app");
    let _core = Core::start(&dir, &shell());
    let (mut w, mut other) = (Window::new(&dir), Window::new(&dir));
    let talk = talking(&mut w, &folder);
    let there = Talk::attach(&mut other, talk.chat);

    talk.send(&mut w, "run touch made");
    let ask = talk.waiting(&mut w);
    assert_eq!(
        (&ask["tool"], &ask["about"]),
        (&json!("Bash"), &json!("touch made"))
    );
    w.field(talk.chat, "status", json!("needs_you"));
    assert_eq!(set_view(&mut w, talk.chat, "terminal"), Err("asks".into()));
    // Nothing but an answer to this request lets it go on.
    let wrong = json!({"request": "r99"});
    let no = talk.answer(&mut w, &wrong, json!({"allow": true}));
    assert_eq!(no, Err("not_found".into()));
    let no = talk.answer(&mut w, &ask, json!({}));
    assert_eq!(no, Err("invalid_params".into()));
    talk.send(&mut w, "meanwhile");
    talk.saw(&mut w, "heard meanwhile");
    let made = Path::new(&folder).join("made");
    assert!(!made.exists());

    let same = there.waiting(&mut other);
    talk.answer(&mut w, &ask, json!({"allow": true})).unwrap();
    let late = there.answer(&mut other, &same, json!({"allow": false}));
    assert_eq!(late, Err("answered".into()));
    talk.saw(&mut w, "allowed it");
    there.saw(&mut other, "allowed it");
    assert!(made.exists());
    there.until(&mut other, "the answer", |i| i["state"] == "allowed");
    let tool = talk.until(&mut w, "a result", |i| i["state"] == "done");
    assert_eq!(tool["result"], "ran it");
    assert_eq!(tool["call"], ask["call"]);

    talk.send(&mut w, "run touch never");
    let ask = talk.waiting(&mut w);
    talk.answer(&mut w, &ask, json!({"allow": false, "words": "not here"}))
        .unwrap();
    talk.saw(&mut w, "refused: not here");
    talk.until(&mut w, "the refusal", |i| i["state"] == "refused");
    w.field(talk.chat, "status", json!("finished"));
    assert!(!Path::new(&folder).join("never").exists());
}

#[test]
fn a_question_is_answered_and_a_turn_stopped() {
    let dir = Dir::new();
    stand_in(&dir);
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let talk = talking(&mut w, &dir.folder("app"));
    let stop = json!({"chat": talk.chat});
    assert_eq!(w.call("talk.interrupt", stop.clone()), Err("idle".into()));
    talk.send(&mut w, "question");
    let ask = talk.waiting(&mut w);
    assert_eq!(ask["questions"][0]["options"][1]["label"], "Right");
    w.field(talk.chat, "status", json!("needs_you"));
    let no = talk.answer(&mut w, &ask, json!({"allow": true}));
    assert_eq!(no, Err("invalid_params".into()));
    let answers = json!({"allow": true, "answers": {"Which way?": "Right"}});
    talk.answer(&mut w, &ask, answers).unwrap();
    talk.saw(&mut w, "answered Right");
    w.field(talk.chat, "status", json!("finished"));

    talk.send(&mut w, "hang");
    talk.until(&mut w, "a half text", |i| {
        i["text"] == "half a" && i["open"] == true
    });
    w.field(talk.chat, "status", json!("working"));
    assert_eq!(set_view(&mut w, talk.chat, "terminal"), Err("busy".into()));
    w.ok("talk.interrupt", stop.clone());
    talk.saw(&mut w, "You stopped this turn.");
    talk.saw(&mut w, "half a");
    w.field(talk.chat, "status", json!("idle"));
    // A request that waits is refused with it.
    talk.send(&mut w, "run touch never");
    talk.waiting(&mut w);
    w.ok("talk.interrupt", stop);
    talk.until(&mut w, "the refusal", |i| i["state"] == "refused");
    talk.send(&mut w, "more");
    talk.saw(&mut w, "heard more");
    assert_eq!(talk.now(&w).0, "open");
}

#[test]
fn a_talk_goes_on_without_a_window_and_shows_older_messages() {
    let dir = Dir::new();
    stand_in(&dir);
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let talk = talking(&mut w, &dir.folder("app"));
    let chat = talk.chat;
    for i in 0..110 {
        talk.send(&mut w, &format!("m{i}"));
    }
    talk.saw(&mut w, "heard m109");
    let before = talk.texts(&w, &["user", "text", "note"]);
    talk.send(&mut w, "run touch made");
    talk.waiting(&mut w);
    drop(w);

    let mut w = Window::new(&dir);
    let talk = Talk::attach(&mut w, chat);
    assert_eq!(talk.first["more"], true);
    let first = talk.first["items"][0]["n"].clone();
    let older = json!({"chat": chat, "before": first});
    let older = w.ok("talk.older", older);
    assert_eq!(
        (&older["more"], &older["shortened"]),
        (&json!(false), &json!(false))
    );
    let mut all: Vec<Value> = older["items"].as_array().unwrap().clone();
    all.extend(talk.now(&w).2);
    let texts: Vec<&str> = all.iter().map(|i| i["text"].as_str().unwrap()).collect();
    assert_eq!(texts[..before.len()], before);
    let ask = talk.waiting(&mut w);
    talk.answer(&mut w, &ask, json!({"allow": true})).unwrap();
    talk.saw(&mut w, "allowed it");
}

#[test]
fn an_agent_that_does_not_end_is_gone_before_the_talk_starts() {
    let dir = Dir::new();
    stand_in(&dir);
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let chat = started(&mut w, &dir.folder("app"), "stubborn");
    w.saw(chat, "deaf");
    set_view(&mut w, chat, "talk").unwrap();
    let lock = format!(
        "{}/lock-{}",
        dir.home(),
        w.chats[&chat]["key"].as_str().unwrap()
    );
    let talk = Talk::attach(&mut w, chat);
    assert_eq!(talk.now(&w).0, "starting");
    talk.state(&mut w, "open");
    talk.saw(&mut w, "heard stubborn");
    talk.send(&mut w, "two");
    talk.saw(&mut w, "heard two");
    // It was killed: nothing else would have left its mark behind.
    assert!(Path::new(&lock).exists());
    assert!(Path::new(&dir.home()).join("clash").exists());
}

fn git(folder: &str, args: &[&str]) {
    let mut git = Command::new("git");
    git.args(["-c", "user.name=t", "-c", "user.email=t@t", "-C", folder]);
    assert!(git.args(args).output().unwrap().status.success());
}

#[test]
fn a_separate_copy_stays_through_both_changes() {
    let dir = Dir::new();
    stand_in(&dir);
    let folder = dir.folder("app");
    std::fs::write(format!("{folder}/a.txt"), "a\n").unwrap();
    git(&folder, &["init", "-q"]);
    git(&folder, &["add", "."]);
    git(&folder, &["commit", "-qm", "one"]);
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    started(&mut w, &folder, "first");
    let chat = started(&mut w, &folder, "second");
    let copy = w.chats[&chat]["copy"]["folder"]
        .as_str()
        .unwrap()
        .to_owned();
    // Nothing has changed in it, which would delete it were the agent gone.
    set_view(&mut w, chat, "talk").unwrap();
    let talk = Talk::attach(&mut w, chat);
    talk.state(&mut w, "open");
    talk.send(&mut w, "run touch made");
    let ask = talk.waiting(&mut w);
    talk.answer(&mut w, &ask, json!({"allow": true})).unwrap();
    w.copied(chat, 1);
    assert!(Path::new(&copy).join("made").exists());
    assert!(!Path::new(&folder).join("made").exists());
    w.output.clear();
    set_view(&mut w, chat, "terminal").unwrap();
    w.saw(chat, "kept:allowed it:");
    w.copied(chat, 1);
    assert_eq!(w.chats[&chat]["copy"]["folder"], copy);
    assert!(Path::new(&copy).join("made").exists());
}

#[test]
fn a_talk_has_the_account_of_its_chat_and_can_change_it() {
    let dir = Dir::new();
    stand_in(&dir);
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let add = |w: &mut Window, name: &str| {
        let a = w.ok("account.add", json!({"agent": "claude", "name": name}));
        let part = |name: &str| a[name].as_str().unwrap().to_owned();
        (part("id"), part("folder"))
    };
    let (one, two) = (add(&mut w, "One"), add(&mut w, "Two"));
    w.ok(
        "account.choose",
        json!({"agent": "claude", "account": one.0}),
    );
    let talk = talking(&mut w, &dir.folder("app"));
    w.saw(talk.chat, &format!("talk:resume:{}:", one.1));
    w.field(talk.chat, "account", json!(one.0));
    let to = json!({"chat": talk.chat, "agent": "claude", "account": two.0, "resume": true});
    w.ok("chat.setAccount", to);
    w.saw(talk.chat, &format!("talk:fork:{}:", two.1));
    w.field(talk.chat, "account", json!(two.0));
    talk.state(&mut w, "open");
    talk.send(&mut w, "on");
    talk.saw(&mut w, "heard on");
    let all = ["first", "heard first", "on", "heard on"];
    assert_eq!(talk.texts(&w, &["user", "text"]), all);
}

#[test]
fn a_restart_brings_a_talk_back_as_a_talk() {
    let dir = Dir::new();
    stand_in(&dir);
    let core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let talk = talking(&mut w, &dir.folder("app"));
    talk.send(&mut w, "two");
    talk.saw(&mut w, "heard two");
    w.field(talk.chat, "status", json!("finished"));
    drop((w, core));

    let core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let state = w.ok("state.get", json!({}));
    assert_eq!(state["chats"][0]["view"], "talk");
    let chat = state["chats"][0]["id"].as_u64().unwrap();
    let talk = Talk::attach(&mut w, chat);
    talk.state(&mut w, "open");
    talk.send(&mut w, "three");
    talk.saw(&mut w, "heard three");
    let all = [
        "first",
        "heard first",
        "two",
        "heard two",
        "three",
        "heard three",
    ];
    assert_eq!(talk.texts(&w, &["user", "text"]), all);

    // One that has ended stays so, and still shows what was said.
    talk.send(&mut w, "die");
    talk.state(&mut w, "ended");
    drop((w, core));
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let state = w.ok("state.get", json!({}));
    let chat = state["chats"][0]["id"].as_u64().unwrap();
    let talk = Talk::attach(&mut w, chat);
    talk.saw(&mut w, "heard three");
    assert!(talk.state(&mut w, "ended").is_some());
    // Closed and opened again from the history, it is a talk that runs.
    w.ok("chat.close", json!({"chat": chat, "force": true}));
    let key = w.history(&dir.folder("app"))[0]["key"].clone();
    let open = w.ok("history.open", json!({"key": key, "cols": 80, "rows": 24}));
    assert_eq!(open["view"], "talk");
    let talk = Talk::attach(&mut w, open["id"].as_u64().unwrap());
    talk.state(&mut w, "open");
    talk.saw(&mut w, "heard three");
}

#[test]
fn an_agent_that_dies_says_so_and_can_be_continued() {
    let dir = Dir::new();
    stand_in(&dir);
    let _core = Core::start(&dir, &shell());
    let mut w = Window::new(&dir);
    let talk = talking(&mut w, &dir.folder("app"));
    talk.send(&mut w, "die");
    let why = talk.state(&mut w, "ended").unwrap();
    assert!(why.contains("in the middle"), "{why}");
    talk.saw(&mut w, "half a");
    w.field(talk.chat, "agent", Value::Null);
    w.field(talk.chat, "status", json!("shell"));
    let send = json!({"chat": talk.chat, "text": "x"});
    assert_eq!(w.call("talk.send", send), Err("ended".into()));
    set_view(&mut w, talk.chat, "talk").unwrap();
    talk.state(&mut w, "open");
    talk.send(&mut w, "again");
    talk.saw(&mut w, "heard again");

    // A program that is not there gives a reason too.
    talk.send(&mut w, "die");
    talk.state(&mut w, "ended");
    std::fs::remove_file(format!("{}/claude", dir.folder("bin"))).unwrap();
    std::fs::write(
        format!("{}/claude", dir.folder("bin")),
        "#!/bin/sh\nexit 1\n",
    )
    .unwrap();
    set_view(&mut w, talk.chat, "talk").unwrap();
    w.until("another reason", |w| {
        talk.now(w)
            .1
            .is_some_and(|why| why.contains("could not start"))
    });
    // And the pipes of all of them are gone.
    let pipes = std::fs::read_dir(dir.data().join("talks")).unwrap();
    assert_eq!(pipes.count(), 0);
}

/// Every file below a folder that holds a word.
fn holding(folder: &Path, word: &str, found: &mut Vec<String>) {
    for entry in std::fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            holding(&path, word, found);
        } else if path.is_file() && common::contains(&std::fs::read(&path).unwrap(), word) {
            found.push(path.display().to_string());
        }
    }
}

#[test]
fn odd_lines_end_nothing_and_no_word_is_written_down() {
    let dir = Dir::new();
    stand_in(&dir);
    let log = dir.0.join("log");
    let mut cmd = command(&dir, &shell());
    cmd.stderr(std::fs::File::create(&log).unwrap());
    let core = Core::spawn(&dir, cmd);
    let mut w = Window::new(&dir);
    let talk = talking(&mut w, &dir.folder("app"));
    talk.send(&mut w, "hush-said");
    talk.saw(&mut w, "heard hush-said");
    talk.send(&mut w, "odd");
    talk.saw(&mut w, "still here");
    let notes = talk.texts(&w, &["note"]);
    assert_eq!(notes.len(), 3, "{notes:?}");
    assert!(notes[0].contains("moonrise") && notes[2].contains("tide"));
    assert!(notes[1].contains("too long"));
    let long = json!({"chat": talk.chat, "text": "hush-".repeat(60_000)});
    assert_eq!(w.call("talk.send", long), Err("invalid_params".into()));
    talk.send(&mut w, "run echo hush-run");
    let ask = talk.waiting(&mut w);
    talk.answer(&mut w, &ask, json!({"allow": false, "words": "hush-no"}))
        .unwrap();
    talk.saw(&mut w, "refused: hush-no");
    talk.send(&mut w, "die");
    talk.state(&mut w, "ended");
    drop((w, core));
    let mut found = Vec::new();
    holding(&dir.data(), "hush-", &mut found);
    assert!(found.is_empty(), "{found:?}");
    assert!(!common::contains(&std::fs::read(&log).unwrap(), "hush-"));
}

#[test]
fn a_window_that_reads_nothing_holds_nobody_up() {
    let dir = Dir::new();
    stand_in(&dir);
    let _core = Core::start(&dir, &shell());
    let (mut w, mut slow) = (Window::new(&dir), Window::new(&dir));
    let talk = talking(&mut w, &dir.folder("app"));
    let there = Talk::attach(&mut slow, talk.chat);
    // 24 MB, more than waits for one window and more than is kept.
    talk.send(&mut w, "flood");
    // Not with `saw`, which puts all 24 MB together again after each message.
    let end = |w: &Window| {
        let whole = |i: &Value| i["text"] == "the end" && i["open"] != true;
        let in_all = |e: &Value| {
            e["data"]["items"]
                .as_array()
                .is_some_and(|all| all.iter().any(whole))
        };
        w.events
            .iter()
            .any(|e| whole(&e["data"]["item"]) || in_all(e))
    };
    w.until("the end", end);
    w.field(talk.chat, "status", json!("finished"));
    slow.until("the end at the slow one", end);
    there.saw(&mut slow, "the end");
    let reset = |e: &Value| e["event"] == "talk.reset";
    assert!(slow.events.iter().any(reset));
    let part = Talk::attach(&mut slow, talk.chat);
    assert_eq!(part.first["shortened"], true);
}

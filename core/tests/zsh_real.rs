//! The zsh integration against this user's real configuration. Running it
//! writes to the shell history, see README.md.
#![cfg(unix)]
mod common;

use common::*;
use serde_json::json;

fn contents(home: &str) -> Vec<Option<Vec<u8>>> {
    [".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zshrc.local"]
        .map(|file| std::fs::read(format!("{home}/{file}")).ok())
        .into()
}

#[test]
#[ignore = "uses the real zsh configuration"]
fn real_zsh_configuration() {
    let home = std::env::var("HOME").unwrap();
    let before = contents(&home);
    let dir = Dir::new();
    let folder = dir.folder("real zsh");
    let zsh = if cfg!(target_os = "macos") {
        "/bin/zsh"
    } else {
        "/usr/bin/zsh"
    };
    let mut cmd = command(&dir, zsh);
    cmd.env("HOME", &home);
    let _core = Core::spawn(&dir, cmd);
    let mut w = Window::new(&dir);
    let started = std::time::Instant::now();
    let chat = w.ok(
        "chat.create",
        json!({"folder": home, "cols": 100, "rows": 30}),
    )["id"]
        .as_u64()
        .unwrap();
    w.attach(chat);
    // The folder report of the first prompt proves the hooks are in.
    w.until("the first prompt", |w| {
        w.output
            .get(&chat)
            .is_some_and(|o| contains(o, "\x1b]6973;"))
    });
    println!("first prompt after {:?}", started.elapsed());
    w.input(chat, &format!("cd '{folder}'\r"));
    w.field(chat, "cwd", json!(folder));
    w.input(chat, "false\r");
    w.field(chat, "title", json!("false"));
    w.input(chat, "print -r -- status=$?.$((6*7))\r");
    w.saw(chat, "status=1.42");
    w.field(chat, "title", json!("print -r -- status=$?.$((6*7))"));
    w.input(chat, " true kept-private\r");
    w.input(chat, "print -r -- hooks=${precmd_functions[(I)_ta_precmd]}.${preexec_functions[(I)_ta_preexec]}.${ZDOTDIR-unset}\r");
    w.saw(chat, ".unset");
    assert!(
        !w.chats[&chat]["title"]
            .as_str()
            .unwrap()
            .contains("private")
    );
    let screen = &w.output[&chat];
    for complaint in [
        "command not found: _ta",
        "_ta_send:",
        "parse error",
        ".zshenv:",
    ] {
        assert!(!contains(screen, complaint), "{complaint}");
    }
    w.ok("chat.close", json!({"chat": chat}));
    assert_eq!(w.history(&folder).len(), 1);
    assert!(contents(&home) == before, "configuration files changed");
}

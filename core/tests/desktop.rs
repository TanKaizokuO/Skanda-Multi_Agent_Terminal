//! Control of the desktop, against a compositor or an X server that each test
//! starts for itself. The core is told that one and never learns of the desktop
//! of the person who runs the tests: `common::command` takes it away.

// Little of this can run elsewhere.
#![cfg_attr(not(target_os = "linux"), allow(dead_code, unused_imports))]

mod common;

use common::{Core, DISPLAY, Dir, LIMIT, Window, command, contains};
use serde_json::{Value, json};
use std::process::Command;
use std::time::{Duration, Instant};

fn shell() -> String {
    std::env::var("CORE_TEST_SHELL").unwrap_or_else(|_| {
        if cfg!(windows) {
            "powershell"
        } else {
            "/bin/bash"
        }
        .into()
    })
}

/// A core for a desktop, its window, and the chats whose agents use tools.
struct Test {
    core: Core,
    w: Window,
    dir: Dir,
}

impl Test {
    /// Started in the desktop that `env` names.
    fn start(env: &[(String, String)], ms: Option<u32>) -> Self {
        let dir = Dir::new();
        let mut command = command(&dir, &shell());
        command.envs(env.iter().cloned());
        let log = std::fs::File::create(dir.0.join("core.log")).unwrap();
        command.stderr(log);
        if let Some(ms) = ms {
            command.env("CORE_TEST_CONTROL_MS", ms.to_string());
        }
        let core = Core::spawn(&dir, command);
        let mut w = Window::new(&dir);
        w.ok("tools.offer", json!({"groups": []}));
        Self { core, w, dir }
    }

    fn chat(&mut self) -> (u64, String) {
        let chat = self.w.chat(&self.dir.folder("a"));
        let key = self.w.chats[&chat]["key"].as_str().unwrap().to_owned();
        (chat, key)
    }

    fn tools(&mut self) -> Value {
        self.w.ok("state.get", json!({}))["tools"].take()
    }

    fn group(&mut self) -> Value {
        let tools = self.tools();
        let mut groups = tools["groups"].as_array().unwrap().iter();
        groups.find(|g| g["id"] == "computer").unwrap().clone()
    }

    /// Waits for a state of the tools, as the window is told it.
    fn until(&mut self, what: &str, done: impl Fn(&Value) -> bool) {
        let until = Instant::now() + LIMIT;
        loop {
            let tools = self.tools();
            if done(&tools) {
                return;
            }
            assert!(Instant::now() < until, "waiting for {what}: {tools}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Waits until the core knows the desktop.
    fn looked(&mut self) {
        self.until("the look at the desktop", |tools| {
            let mut groups = tools["groups"].as_array().unwrap().iter();
            groups.any(|g| g["id"] == "computer" && g["problem"].is_null())
        });
    }

    /// Waits until a window has the keyboard.
    fn front(&mut self, key: &str) {
        let until = Instant::now() + LIMIT;
        loop {
            let list = self.run(key, "list_windows", json!({})).unwrap();
            if list.to_string().contains(r#"\"hasKeyboard\":true"#) {
                return;
            }
            assert!(Instant::now() < until, "no window has the keyboard: {list}");
        }
    }

    fn switch_on(&mut self) {
        self.looked();
        self.w
            .ok("tools.switch", json!({"group": "computer", "on": true}));
    }

    fn allow(&mut self, chat: u64) {
        self.answer(chat, "allow");
    }

    fn answer(&mut self, chat: u64, answer: &str) {
        self.w.ok(
            "tools.permit",
            json!({"chat": chat, "group": "computer", "answer": answer}),
        );
    }

    fn send(&mut self, key: &str, tool: &str, arguments: Value) -> u64 {
        let call = json!({"key": key, "tool": tool, "arguments": arguments});
        self.w.send("tool.call", call)
    }

    fn run(&mut self, key: &str, tool: &str, arguments: Value) -> Result<Value, String> {
        let id = self.send(key, tool, arguments);
        self.w.said(id)
    }

    fn refused(&mut self, key: &str, tool: &str, arguments: Value, why: &str) {
        let said = self.run(key, tool, arguments).unwrap_err();
        assert!(said.contains(why), "{said:?} does not say {why:?}");
    }

    fn actions(&mut self, chat: u64) -> Vec<Value> {
        let list = self.w.ok("control.actions", json!({"chat": chat}));
        list["actions"].as_array().unwrap().clone()
    }
}

/// Ends a program that a test started, and only that.
struct Ends(std::process::Child);

impl Drop for Ends {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn wait<T>(what: &str, mut get: impl FnMut() -> Option<T>) -> T {
    let until = Instant::now() + LIMIT;
    loop {
        if let Some(got) = get() {
            return got;
        }
        assert!(Instant::now() < until, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// The dots of a picture that a tool gave: width, height, and red, green, blue.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn dots(result: &Value) -> (usize, usize, Vec<u8>) {
    let signs = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let data = result["content"][0]["data"].as_str().unwrap();
    let (mut file, mut all, mut bits) = (Vec::new(), 0u32, 0);
    for c in data.trim_end_matches('=').chars() {
        all = all << 6 | signs.find(c).unwrap() as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            file.push((all >> bits) as u8);
        }
    }
    let decoder = png::Decoder::new(std::io::Cursor::new(file));
    let mut reader = decoder.read_info().unwrap();
    let mut out = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut out).unwrap();
    (info.width as usize, info.height as usize, out)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn dot(picture: &(usize, usize, Vec<u8>), x: usize, y: usize) -> [u8; 3] {
    picture.2[(y * picture.0 + x) * 3..][..3]
        .try_into()
        .unwrap()
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn green([red, green, blue]: [u8; 3]) -> bool {
    red < 40 && green > 150 && blue < 40
}

/// What a command in a chat asks for is not the user's word.
#[cfg(unix)]
fn a_chat_cannot_allow(t: &mut Test) {
    let (chat, _) = t.chat();
    t.switch_on();
    let script = t.dir.0.join("ask.py");
    let permit = json!({"chat": chat, "group": "computer", "answer": "allow"});
    let text = format!(
        "import json,socket,struct\ns=socket.socket(socket.AF_UNIX);s.connect({:?})\n\
         def ask(i,m,p):\n b=b'\\0'+json.dumps(dict(id=i,method=m,params=p)).encode();s.sendall(struct.pack('<I',len(b))+b)\n\
         ask(1,'hello',dict(protocol=1,events=False));ask(2,'tools.permit',{permit})\n\
         while True:\n n=struct.unpack('<I',s.recv(4,socket.MSG_WAITALL))[0];m=json.loads(s.recv(n,socket.MSG_WAITALL)[1:])\n \
         if m['id']==2: print('CODE='+m['error']['code'] if 'error' in m else 'IN');break\n",
        t.dir.socket()
    );
    std::fs::write(&script, text).unwrap();
    t.w.input(chat, &format!("python3 {}\n", script.display()));
    t.w.saw(chat, "CODE=refused");
    assert_eq!(t.tools()["control"], Value::Null);
}

/// A test that fails shows what the core wrote.
impl Drop for Test {
    fn drop(&mut self) {
        if std::thread::panicking() {
            let log = std::fs::read_to_string(self.dir.0.join("core.log"));
            eprintln!("core.log: {}", log.unwrap_or_default());
        }
    }
}

/// Where nothing can be controlled: no desktop at all, and every system but
/// Linux. On macOS this is the gate, as nobody has asked to try it.
#[test]
fn without_a_known_desktop_the_tools_are_not_there_and_settings_says_why() {
    let mut t = Test::start(&[], None);
    let (_, key) = t.chat();
    let words = if cfg!(target_os = "linux") {
        "without a desktop"
    } else {
        "cannot do this on"
    };
    t.until("the reason", |tools| {
        let mut groups = tools["groups"].as_array().unwrap().iter();
        groups.any(|g| g["problem"].as_str().is_some_and(|p| p.contains(words)))
    });
    assert_eq!(t.group()["on"], false);
    let on = json!({"group": "computer", "on": true});
    assert_eq!(t.w.call("tools.switch", on), Err("refused".into()));
    let list = t.w.ok("tool.list", json!({"key": key}));
    assert!(!list.to_string().contains("take_picture"), "{list}");
    t.refused(&key, "take_picture", json!({}), words);
    t.refused(&key, "type_text", json!({"text": "a"}), words);
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use objc2_core_graphics as cg;
    use std::io::{BufRead, BufReader, Write};
    use std::process::Stdio;
    use std::sync::{Arc, Mutex, MutexGuard};

    const TRY: &str = "SKANDA_TRY_MAC_DESKTOP";

    /// What Settings says once the core has looked.
    fn says(value: &str) -> Option<String> {
        let mut t = Test::start(&[(TRY.into(), value.into())], None);
        let looks = "Skanda is looking at this desktop.";
        t.until("the look at the desktop", |tools| {
            let mut groups = tools["groups"].as_array().unwrap().iter();
            groups.any(|g| g["id"] == "computer" && g["problem"] != looks)
        });
        t.group()["problem"].as_str().map(str::to_owned)
    }

    /// Needs no permission, and asks for none.
    #[test]
    fn only_the_variable_opens_the_gate() {
        for closed in ["", "0", "yes"] {
            let said = says(closed).unwrap();
            assert!(said.contains("cannot do this on macOS yet"), "{said}");
        }
        // What is said now depends on this Mac: a permission that is missing,
        // most of all. It is never the gate.
        let said = says("1").unwrap_or_default();
        eprintln!("with the variable: {said:?}");
        assert!(!said.contains("yet"), "{said}");
    }

    #[test]
    fn the_mark_is_not_shown_while_the_gate_is_closed() {
        let mut core = Command::new(env!("CARGO_BIN_EXE_core"));
        let out = core.arg("--mark").env_remove(TRY).stdin(Stdio::null());
        let out = out.output().unwrap();
        assert!(!out.status.success() && out.stdout.is_empty());
    }

    /// Shows the mark on the desktop of whoever runs this, so it runs only on
    /// request, as in CI. It needs no permission and presses nothing.
    #[test]
    #[ignore = "shows the mark on this desktop for a moment"]
    fn the_mark_is_shown_and_answers() {
        let _one = alone();
        let mut core = Command::new(env!("CARGO_BIN_EXE_core"));
        core.arg("--mark").env(TRY, "1");
        let mut child = core
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let (send, lines) = std::sync::mpsc::channel();
        let out = BufReader::new(child.stdout.take().unwrap());
        std::thread::spawn(move || {
            for line in out.lines().map_while(Result::ok) {
                let _ = send.send(serde_json::from_str::<Value>(&line).unwrap());
            }
        });
        let next = |name: &str| loop {
            let said = lines.recv_timeout(Duration::from_secs(15));
            let said = said.unwrap_or_else(|e| panic!("waiting for {name}: {e}"));
            assert!(said["Broken"].is_null(), "{said}");
            if said == name || !said[name].is_null() {
                eprintln!("{said}");
                return said;
            }
        };
        assert_eq!(next("Ready")["Ready"], true, "the stop key is not there");
        next("Seen");
        let mut to = child.stdin.take().unwrap();
        writeln!(to, "{}", json!({"Under": [300, 300]})).unwrap();
        assert!(next("Under")["Under"].as_u64().unwrap() > 0);
        writeln!(to, "{}", json!("Layout")).unwrap();
        let layout = next("Layout")["Layout"].take();
        assert!(layout.as_array().unwrap().contains(&json!([0, true, "A"])));
        // It goes with the core.
        drop(to);
        let until = Instant::now() + LIMIT;
        while child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < until, "the mark stays without the core");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// The window of `examples/mac_window.rs`, which says all that it gets.
    struct Target {
        _ends: Ends,
        said: Arc<Mutex<Vec<Value>>>,
    }

    impl Target {
        /// `name` is what macOS calls the program.
        fn start(t: &Test, name: &str, arguments: &[&str]) -> Self {
            let here = std::env::current_exe().unwrap();
            let built = here.parent().unwrap().with_file_name("examples");
            let program = t.dir.0.join(name);
            std::fs::copy(built.join("mac_window"), &program)
                .expect("cargo build --example mac_window comes first");
            let mut child = Command::new(program);
            let child = child.args(arguments).stdout(Stdio::piped()).spawn();
            let mut child = child.unwrap();
            let out = BufReader::new(child.stdout.take().unwrap());
            let said = Arc::new(Mutex::new(Vec::new()));
            let notes = said.clone();
            std::thread::spawn(move || {
                for line in out.lines().map_while(Result::ok) {
                    let line = serde_json::from_str(&line).unwrap();
                    notes.lock().unwrap().push(line);
                }
            });
            let target = Self {
                _ends: Ends(child),
                said,
            };
            target.state("the window in front", |s| s["front"] == true);
            target
        }

        fn all(&self, kind: &str) -> Vec<Value> {
            let said = self.said.lock().unwrap();
            said.iter()
                .filter_map(|one| one.get(kind).cloned())
                .collect()
        }

        /// Waits until the window is as it should be.
        fn state(&self, what: &str, done: impl Fn(&Value) -> bool) -> Value {
            let until = Instant::now() + LIMIT;
            loop {
                let last = self.all("state").pop().unwrap_or_default();
                if done(&last) {
                    return last;
                }
                assert!(Instant::now() < until, "waiting for {what}: {last}");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        fn written(&self) -> usize {
            let last = self.all("state").pop().unwrap();
            last["text"].as_str().unwrap().chars().count()
        }

        /// The middle of the window.
        fn middle(&self) -> (i64, i64) {
            let state = self.state("a place", |s| !s["rect"].is_null());
            let side = |i: usize| state["rect"][i].as_i64().unwrap();
            (side(0) + side(2) / 2, side(1) + side(3) / 2)
        }
    }

    /// There is one desktop for all tests.
    fn alone() -> MutexGuard<'static, ()> {
        static ONE: Mutex<()> = Mutex::new(());
        ONE.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A chat that has been allowed to control this desktop.
    fn allowed(ms: Option<u32>) -> (Test, u64, String) {
        let mut t = Test::start(&[(TRY.into(), "1".into())], ms);
        let (chat, key) = t.chat();
        t.switch_on();
        t.allow(chat);
        (t, chat, key)
    }

    fn list(t: &mut Test, key: &str) -> Value {
        let list = t.run(key, "list_windows", json!({})).unwrap();
        serde_json::from_str(list["content"][0]["text"].as_str().unwrap()).unwrap()
    }

    /// Takes a picture. Gives it, the dot for a place, and the middle of what
    /// that dot stands for.
    type Seen = (usize, usize, Vec<u8>);
    fn aim(t: &mut Test, key: &str, (x, y): (i64, i64)) -> (Seen, (i64, i64), (i64, i64)) {
        let screen = list(t, key)["screens"][0].clone();
        let side = |name: &str| screen[name].as_i64().unwrap();
        let seen = dots(&t.run(key, "take_picture", json!({})).unwrap());
        let (w, h) = (seen.0 as i64, seen.1 as i64);
        let (all_w, all_h) = (side("width"), side("height"));
        assert!(
            (w * all_h - h * all_w).abs() <= all_w,
            "{w} by {h} of {screen}"
        );
        let dot = (x * w / all_w, y * h / all_h);
        let back = |dot: i64, all: i64, of: i64| (2 * dot + 1) * all / (2 * of);
        (seen, dot, (back(dot.0, all_w, w), back(dot.1, all_h, h)))
    }

    /// Sends keys as another program does, which is as near to a keyboard as a
    /// machine without one gets.
    fn stop_key() {
        let source = cg::CGEventSource::new(cg::CGEventSourceStateID::HIDSystemState);
        let (control, option) = (1 << 18, 1 << 19);
        for (code, down, flags) in [
            (0x3b, true, control),
            (0x3a, true, control | option),
            (0x35, true, control | option),
            (0x35, false, control | option),
            (0x3a, false, control),
            (0x3b, false, 0),
        ] {
            let event = cg::CGEvent::new_keyboard_event(source.as_deref(), code, down);
            cg::CGEvent::set_flags(event.as_deref(), cg::CGEventFlags(flags));
            cg::CGEvent::post(cg::CGEventTapLocation::HIDEventTap, event.as_deref());
        }
    }

    /// The keys, modifiers and buttons that macOS takes to be down.
    fn held() -> Vec<String> {
        let mut held = Vec::new();
        for state in [
            cg::CGEventSourceStateID::CombinedSessionState,
            cg::CGEventSourceStateID::HIDSystemState,
        ] {
            let keys = (0..128).filter(|&key| cg::CGEventSource::key_state(state, key));
            held.extend(keys.map(|key| format!("key {key:#x} in {}", state.0)));
            let flags = cg::CGEventSource::flags_state(state).0 & 0x00fe_0000;
            if flags != 0 {
                held.push(format!("flags {flags:#x} in {}", state.0));
            }
            for button in 0..3 {
                if cg::CGEventSource::button_state(state, cg::CGMouseButton(button)) {
                    held.push(format!("button {button} in {}", state.0));
                }
            }
        }
        held
    }

    fn all_up() {
        let until = Instant::now() + Duration::from_secs(3);
        while !held().is_empty() {
            assert!(Instant::now() < until, "still down: {:?}", held());
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn mark_of(t: &Test) -> u32 {
        wait("the process of the mark", || {
            let core = t.core.0.id().to_string();
            let mut found = Command::new("pgrep");
            let found = found
                .args(["-P", &core, "-f", "core --mark"])
                .output()
                .unwrap()
                .stdout;
            String::from_utf8(found).unwrap().trim().parse().ok()
        })
    }

    #[test]
    #[ignore = "uses this desktop"]
    fn a_window_is_clicked_typed_into_and_seen() {
        let _one = alone();
        let (mut t, chat, key) = allowed(None);
        let target = Target::start(&t, "target", &[]);
        t.front(&key);
        t.until("the stop key", |tools| {
            tools["control"]["stopKey"] == "Ctrl+Option+Escape"
        });
        let windows = list(&mut t, &key);
        eprintln!("{windows}");
        let mine = target.state("a place", |s| !s["rect"].is_null());
        let listed = windows["windows"].as_array().unwrap().iter();
        let listed = listed.clone().find(|w| w["app"] == "target").unwrap();
        assert_eq!(listed["id"], mine["id"]);
        assert_eq!(
            (&listed["title"], &listed["hasKeyboard"]),
            (&json!("Target"), &json!(true))
        );

        let (seen, dot_at, at) = aim(&mut t, &key, target.middle());
        let colour = dot(&seen, dot_at.0 as usize, dot_at.1 as usize);
        assert!(green(colour), "{colour:?} at {dot_at:?}");
        t.run(
            &key,
            "click",
            json!({"x": dot_at.0, "y": dot_at.1, "count": 2}),
        )
        .unwrap();
        wait("two clicks", || {
            (target.all("down").len() == 2).then_some(())
        });
        for (i, click) in target.all("down").iter().enumerate() {
            let want = json!({"button": 0, "count": i + 1, "x": at.0 as f64 + 0.5, "y": at.1 as f64 + 0.5});
            assert_eq!(click, &want);
        }

        // The mark lies over the upper edge of the window, and lets the click through.
        let top = mine["rect"][1].as_i64().unwrap() + 20;
        let (seen, dot_at, _) = aim(&mut t, &key, (target.middle().0, top));
        eprintln!(
            "the mark is {:?}",
            dot(&seen, dot_at.0 as usize, dot_at.1 as usize)
        );
        t.run(
            &key,
            "click",
            json!({"x": dot_at.0, "y": dot_at.1, "button": "right"}),
        )
        .unwrap();
        wait("a click below the mark", || {
            (target.all("down").len() == 3).then_some(())
        });
        assert_eq!(target.all("down")[2]["button"], 1);

        let acts = t.actions(chat);
        let clicks = acts.iter().filter(|a| a["tool"] == "click");
        let windows: Vec<&Value> = clicks.map(|a| &a["window"]).collect();
        assert_eq!(windows, ["Target", "Target"]);

        let (_, dot_at, _) = aim(&mut t, &key, target.middle());
        for (right, down) in [(0, 2), (0, -1), (1, 0)] {
            target
                .said
                .lock()
                .unwrap()
                .retain(|one| one.get("wheel").is_none());
            let to = json!({"x": dot_at.0, "y": dot_at.1, "right": right, "down": down});
            t.run(&key, "scroll", to).unwrap();
            let got = wait("the wheel", || target.all("wheel").pop());
            eprintln!("{right} right and {down} down gives {got}");
            // macOS counts to the left and up.
            let sign = |name: &str| got[name].as_f64().unwrap().partial_cmp(&0.0);
            assert_eq!(sign("x"), 0.partial_cmp(&right));
            assert_eq!(sign("y"), 0.partial_cmp(&down));
        }

        let text = "Hello, ÄÖ € 😀 {~\\} é";
        t.run(&key, "type_text", json!({"text": text})).unwrap();
        target.state("the text", |s| s["text"] == text);
        t.run(&key, "press_keys", json!({"keys": "cmd+a"})).unwrap();
        wait("the shortcut", || {
            let last = target.all("key").pop()?;
            (last == json!({"key": "a", "flags": 1 << 20})).then_some(())
        });
        all_up();
    }

    /// Presses it while the agent types into a window.
    fn stops(arguments: &[&str]) {
        let _one = alone();
        let (mut t, _, key) = allowed(None);
        let target = Target::start(&t, "target", arguments);
        if arguments.contains(&"--full") {
            target.state("the whole screen", |s| s["full"] == true);
            // The mark is above it, and the only thing that is not green.
            wait("the mark in full screen", || {
                let seen = dots(&t.run(&key, "take_picture", json!({})).unwrap());
                let rows = |x: usize| (0..90).filter(|&y| !green(dot(&seen, x, y))).count();
                let (middle, side) = (rows(seen.0 / 2), rows(seen.0 / 4));
                eprintln!("not green: {middle} in the middle, {side} at the side");
                (middle > 15 && side == 0).then_some(())
            });
        }
        t.front(&key);
        t.until("the stop key", |tools| {
            !tools["control"]["stopKey"].is_null()
        });
        let call = t.send(&key, "type_text", json!({"text": "A".repeat(2000)}));
        wait("some text", || (target.written() > 20).then_some(()));
        let pressed = Instant::now();
        stop_key();
        t.until("the end", |tools| tools["control"].is_null());
        eprintln!("{arguments:?}: ended after {:?}", pressed.elapsed());
        assert!(t.w.said(call).unwrap_err().contains("has stopped this"));
        all_up();
        // The window may still have to read what was sent before.
        std::thread::sleep(Duration::from_millis(300));
        let now = target.written();
        std::thread::sleep(Duration::from_millis(600));
        assert_eq!(target.written(), now);
        assert!(now < 2000, "{now}");
        t.refused(&key, "list_windows", json!({}), "has stopped this");
    }

    #[test]
    #[ignore = "uses this desktop"]
    fn the_stop_key_works_while_the_agent_types() {
        stops(&[]);
    }

    #[test]
    #[ignore = "uses this desktop"]
    fn the_stop_key_works_in_full_screen() {
        stops(&["--full"]);
    }

    #[test]
    #[ignore = "uses this desktop"]
    fn the_stop_key_works_in_a_password_field() {
        stops(&["--secure"]);
    }

    #[test]
    #[ignore = "uses this desktop"]
    fn a_stop_lets_go_of_shift() {
        let _one = alone();
        let (mut t, _, key) = allowed(None);
        let _target = Target::start(&t, "target", &[]);
        t.front(&key);
        let call = t.send(&key, "type_text", json!({"text": "A".repeat(2000)}));
        // Shows too that `held` sees what is down.
        let down = wait("a key that is down", || {
            Some(held()).filter(|h| !h.is_empty())
        });
        eprintln!("while it types: {down:?}");
        t.w.ok("control.stop", json!({}));
        assert!(t.w.said(call).unwrap_err().contains("has stopped this"));
        all_up();
    }

    #[test]
    #[ignore = "uses this desktop"]
    fn control_and_mark_end_together() {
        let _one = alone();
        let (mut t, chat, key) = allowed(None);
        t.run(&key, "list_windows", json!({})).unwrap();
        let mark = mark_of(&t);
        // SAFETY: a process that this test started through its own core.
        unsafe { libc::kill(mark as i32, libc::SIGKILL) };
        t.until("the end", |tools| tools["control"].is_null());

        t.allow(chat);
        t.run(&key, "list_windows", json!({})).unwrap();
        let mark = mark_of(&t);
        t.core.0.kill().unwrap();
        common::gone(mark.into());

        let (mut t, _, key) = allowed(Some(1500));
        t.run(&key, "list_windows", json!({})).unwrap();
        let mark = mark_of(&t);
        t.until("the end of the time", |tools| tools["control"].is_null());
        common::gone(mark.into());
    }

    #[test]
    #[ignore = "uses this desktop"]
    fn the_own_window_of_skanda_is_left_alone() {
        let _one = alone();
        let (mut t, _, key) = allowed(None);
        let own = "Skanda's own window";
        let socket = t.dir.socket();
        // By its name, and as one that asks the user.
        for (name, arguments) in [
            ("skanda", vec![]),
            ("other", vec!["--offer", socket.to_str().unwrap()]),
        ] {
            let target = Target::start(&t, name, &arguments);
            t.front(&key);
            let (_, at, _) = aim(&mut t, &key, target.middle());
            t.refused(&key, "click", json!({"x": at.0, "y": at.1}), own);
            t.refused(
                &key,
                "scroll",
                json!({"x": at.0, "y": at.1, "down": 1}),
                own,
            );
            t.refused(&key, "type_text", json!({"text": "y"}), own);
            t.refused(&key, "press_keys", json!({"keys": "cmd+q"}), own);
            // Its menu, which macOS draws.
            t.refused(&key, "click", json!({"x": 100, "y": 8}), own);
            for kind in ["down", "wheel", "key"] {
                assert_eq!(target.all(kind), Vec::<Value>::new());
            }
        }
    }

    #[test]
    #[ignore = "uses this desktop"]
    fn a_program_in_a_chat_cannot_allow_it() {
        let _one = alone();
        let mut t = Test::start(&[(TRY.into(), "1".into())], None);
        a_chat_cannot_allow(&mut t);
    }

    fn died(t: &Test, what: &str) {
        let log = std::fs::read_to_string(t.dir.0.join("core.log")).unwrap();
        let n = log.lines().filter(|l| l.contains("EXIT")).count();
        if n > 0 || log.contains("objc") { eprintln!("{what}: {n} died\n{log}"); }
    }

    #[test]
    #[ignore = "stress"]
    fn stress_cold() {
        let _one = alone();
        let mut all = 0;
        for _ in 0..40 {
            let mut t = Test::start(&[(TRY.into(), "1".into())], None);
            for _ in 0..6 { t.chat(); all += 1; }
            std::thread::sleep(Duration::from_millis(200));
            died(&t, "cold");
        }
        eprintln!("STRESS cold: {all} chats");
    }

    #[test]
    #[ignore = "stress"]
    fn stress_busy() {
        let _one = alone();
        let (mut t, _, key) = allowed(None);
        t.run(&key, "list_windows", json!({})).unwrap();
        for _ in 0..150 {
            let id = t.send(&key, "take_picture", json!({}));
            let other = t.send(&key, "list_windows", json!({}));
            let (chat, _) = t.chat();
            let _ = (t.w.said(id), t.w.said(other));
            let _ = t.w.call("chat.close", json!({"chat": chat, "force": true}));
        }
        std::thread::sleep(Duration::from_millis(200));
        let log = std::fs::read_to_string(t.dir.0.join("core.log")).unwrap();
        for l in log.lines().filter(|l| !l.contains("SIGHUP") && !l.contains("Hangup")) { eprintln!("busy: {l}"); }
        eprintln!("STRESS busy done");
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use std::path::{Path, PathBuf};
    use std::process::Stdio;
    use std::sync::{Arc, Mutex};

    fn there(program: &str) -> bool {
        let path = std::env::var_os("PATH").unwrap_or_default();
        let found = std::env::split_paths(&path).any(|dir| dir.join(program).is_file());
        if !found {
            eprintln!("SKIPPED: {program} is not installed");
        }
        found
    }

    /// A Sway without a screen or devices, in a runtime folder of its own.
    struct Sway {
        /// In the order in which they have to end.
        clients: Vec<Ends>,
        _sway: Ends,
        dir: Dir,
        env: Vec<(String, String)>,
    }

    impl Sway {
        fn start(more: &str) -> Option<Self> {
            if !there("sway") || !there("foot") {
                return None;
            }
            let dir = Dir::new();
            let run = dir.0.join("run");
            use std::os::unix::fs::DirBuilderExt;
            let mut private = std::fs::DirBuilder::new();
            private.recursive(true).mode(0o700).create(&run).unwrap();
            let config = dir.0.join("sway.conf");
            let text = format!(
                "xwayland disable\noutput HEADLESS-1 resolution 1280x800 position 0 0\ndefault_border none\n{more}\n"
            );
            std::fs::write(&config, text).unwrap();
            let mut sway = Command::new("sway");
            DISPLAY.iter().for_each(|name| {
                sway.env_remove(name);
            });
            sway.arg("-c").arg(config);
            sway.env("XDG_RUNTIME_DIR", &run)
                .env("WLR_BACKENDS", "headless")
                .env("WLR_RENDERER", "pixman")
                .env("WLR_LIBINPUT_NO_DEVICES", "1")
                .stdout(Stdio::null())
                .stderr(std::fs::File::create(dir.0.join("sway.log")).unwrap());
            let sway = Ends(sway.spawn().unwrap());
            let ipc = format!(".{}.sock", sway.0.id());
            wait("Sway", || {
                let names = std::fs::read_dir(&run).ok()?;
                let names: Vec<String> = names
                    .filter_map(|f| f.ok()?.file_name().into_string().ok())
                    .collect();
                let has = |end: &str| names.iter().any(|n| n.ends_with(end));
                (has("wayland-1") && has(&ipc)).then_some(())
            });
            let env = vec![
                ("XDG_RUNTIME_DIR".into(), run.to_str().unwrap().to_owned()),
                ("WAYLAND_DISPLAY".into(), "wayland-1".into()),
            ];
            Some(Self {
                clients: Vec::new(),
                _sway: sway,
                dir,
                env,
            })
        }

        fn client(&mut self, program: &str, arguments: &[&str]) {
            let mut client = Command::new(program);
            DISPLAY.iter().for_each(|name| {
                client.env_remove(name);
            });
            client.args(arguments).envs(self.env.iter().cloned());
            client.stdout(Stdio::null()).stderr(Stdio::null());
            self.clients.push(Ends(client.spawn().unwrap()));
        }

        /// A terminal with a green ground that writes all it gets into a file:
        /// what is typed, and clicks as codes.
        fn terminal(&mut self, app: &str) -> PathBuf {
            let file = self.dir.0.join(format!("{app}.txt"));
            let script = format!(
                "stty -icanon -isig -ixon; printf '\\033]11;#00c800\\033\\\\\\033[?1000h\\033[?1006h'; exec cat > '{}'",
                file.display()
            );
            self.client(
                "foot",
                &["-c", "/dev/null", "--app-id", app, "sh", "-c", &script],
            );
            wait("the terminal", || file.exists().then_some(()));
            file
        }
    }

    /// A terminal that has just appeared loses the first keys. One that hears a
    /// click hears those too.
    fn awake(t: &mut Test, key: &str, file: &Path) {
        t.run(key, "take_picture", json!({})).unwrap();
        wait("a click", || {
            t.run(key, "click", json!({"x": 300, "y": 300})).unwrap();
            read(file).contains("\x1b[<0;").then_some(())
        });
    }

    /// Waits until the terminal has got a text, and says what it got instead.
    fn arrives(file: &Path, text: &str) {
        let until = Instant::now() + LIMIT;
        while !read(file).contains(text) {
            assert!(Instant::now() < until, "{:?} has no {text:?}", read(file));
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn read(file: &Path) -> String {
        String::from_utf8_lossy(&std::fs::read(file).unwrap()).into_owned()
    }

    /// Letters, signs with Shift, and what is on no US keyboard.
    const TEXT: &str = "Hi é ß @ { } ~ \\ | \" ' € 日 😀 É!";

    #[test]
    fn under_sway_a_terminal_is_clicked_typed_into_and_seen() {
        let Some(mut sway) = Sway::start("") else {
            return;
        };
        let file = sway.terminal("plain");
        let mut t = Test::start(&sway.env, None);
        let (chat, key) = t.chat();
        t.switch_on();
        t.allow(chat);
        t.front(&key);

        let list = t.run(&key, "list_windows", json!({})).unwrap();
        let list: Value =
            serde_json::from_str(list["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(list["screens"][0]["name"], "HEADLESS-1");
        assert_eq!(list["windows"][0]["app"], "plain");
        assert_eq!(list["windows"][0]["hasKeyboard"], true);

        t.refused(&key, "click", json!({"x": 1, "y": 1}), "picture first");
        let before = wait("the green ground", || {
            let before = dots(&t.run(&key, "take_picture", json!({})).unwrap());
            green(dot(&before, 640, 400)).then_some(before)
        });
        assert_eq!((before.0, before.1), (1280, 800));
        // The mark lies over it, at the middle of the top.
        assert!(!green(dot(&before, 640, 25)));

        // The mark lets the click through.
        for (x, y) in [(640, 400), (640, 25)] {
            t.run(&key, "click", json!({"x": x, "y": y})).unwrap();
        }
        wait("two clicks", || {
            (read(&file).matches("\x1b[<0;").count() >= 4).then_some(())
        });
        t.run(&key, "scroll", json!({"x": 640, "y": 400, "down": 2}))
            .unwrap();
        wait("the wheel", || {
            read(&file).contains("\x1b[<65;").then_some(())
        });
        let so_far = read(&file).len();
        t.run(&key, "type_text", json!({"text": TEXT})).unwrap();
        arrives(&file, TEXT);
        assert_eq!(&read(&file)[so_far..], TEXT);
        t.run(&key, "press_keys", json!({"keys": "ctrl+a"}))
            .unwrap();
        wait("the key", || read(&file).ends_with('\x01').then_some(()));
        let after = dots(&t.run(&key, "take_picture", json!({})).unwrap());
        assert_ne!(before.2, after.2, "the picture shows the text");

        for at in [
            json!({"x": 1280, "y": 0}),
            json!({"x": 0, "y": 800}),
            json!({"x": -1, "y": 0}),
        ] {
            t.refused(&key, "click", at, "outside");
        }
        let id = list["windows"][0]["id"].clone();
        let one = t.run(&key, "take_picture", json!({"window": id})).unwrap();
        assert_eq!(dots(&one).0, 1280);

        let acts = t.actions(chat);
        let typed = acts.iter().find(|a| a["tool"] == "type_text").unwrap();
        assert_eq!(typed["characters"], TEXT.chars().count());
        let clicked = acts
            .iter()
            .find(|a| a["tool"] == "click" && a["done"] == true);
        assert_eq!(clicked.unwrap()["x"], 640);
    }

    #[test]
    fn what_is_typed_stays_out_of_the_list_the_log_the_database_and_the_events() {
        let Some(mut sway) = Sway::start("") else {
            return;
        };
        let file = sway.terminal("plain");
        let mut t = Test::start(&sway.env, None);
        let (chat, key) = t.chat();
        t.switch_on();
        t.allow(chat);
        t.front(&key);
        awake(&mut t, &key, &file);
        let secret = "tr0ub4dor-planted";
        t.run(&key, "type_text", json!({"text": secret})).unwrap();
        arrives(&file, secret);
        // One that fails, and one that is spelled key by key.
        let broken = format!("{secret}\u{7}");
        t.refused(&key, "type_text", json!({"text": broken}), "17 characters");
        t.run(&key, "press_keys", json!({"keys": "q"})).unwrap();
        let mut acts = t.actions(chat);
        acts.retain(|a| a["tool"] == "type_text" || a["tool"] == "press_keys");
        assert_eq!(acts.len(), 3);
        assert_eq!(acts[2]["keys"], Value::Null, "{acts:?}");

        let shown = json!([acts, t.w.events, t.tools()]).to_string();
        assert!(!shown.contains(secret), "{shown}");
        t.w.ok("core.shutdown", json!({"force": true}));
        t.core.wait();
        let mut folders = vec![t.dir.0.clone()];
        let mut files = 0;
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else if path.is_file() {
                    files += 1;
                    let bytes = std::fs::read(&path).unwrap();
                    assert!(!contains(&bytes, secret), "{}", path.display());
                }
            }
        }
        assert!(files > 2, "the log and the database were looked at");
    }

    #[test]
    fn it_is_off_then_asks_then_ends_by_itself() {
        let Some(sway) = Sway::start("") else {
            return;
        };
        let mut t = Test::start(&sway.env, Some(1500));
        let (chat, key) = t.chat();
        t.looked();
        assert_eq!(t.group()["on"], false, "off by default");
        t.refused(&key, "list_windows", json!({}), "switched these tools off");
        t.switch_on();

        let asked = t.send(&key, "list_windows", json!({}));
        t.until("the question", |tools| {
            tools["asks"] == json!([{"chat": chat, "group": "computer"}])
        });
        t.answer(chat, "ask");
        assert!(t.w.said(asked).unwrap_err().contains("did not allow"));

        t.allow(chat);
        t.run(&key, "list_windows", json!({})).unwrap();
        t.until("the mark", |tools| {
            tools["control"]["chat"] == chat && tools["control"]["stopKey"] == "Ctrl+Alt+Escape"
        });
        t.until("the end of the time", |tools| tools["control"].is_null());
        // It asks again, and does nothing meanwhile.
        t.send(&key, "list_windows", json!({}));
        t.until("the next question", |tools| {
            tools["asks"].as_array().unwrap().len() == 1
        });
    }

    #[test]
    fn a_stop_ends_the_typing_lets_go_of_the_keys_and_holds() {
        let Some(mut sway) = Sway::start("") else {
            return;
        };
        let file = sway.terminal("plain");
        let mut t = Test::start(&sway.env, None);
        let (chat, key) = t.chat();
        t.switch_on();
        t.allow(chat);
        t.front(&key);
        let long = "A".repeat(2000);
        let call = t.send(&key, "type_text", json!({"text": long}));
        wait("some text", || (read(&file).len() > 20).then_some(()));
        t.w.ok("control.stop", json!({}));
        assert!(t.w.said(call).unwrap_err().contains("has stopped this"));
        wait("the line in the list", || {
            let acts = t.actions(chat);
            (acts.last()?["done"] == false).then_some(())
        });
        // A key that is held would go on by itself.
        let now = read(&file).len();
        std::thread::sleep(Duration::from_millis(900));
        assert_eq!(read(&file).len(), now);
        assert!(now < 2000, "{now}");
        t.refused(&key, "list_windows", json!({}), "has stopped this");
        assert_eq!(t.tools()["asks"], json!([]), "it does not even ask");

        // The user lets it go on, and stops it with the key while the other app
        // is in front.
        t.allow(chat);
        t.until("the stop key", |tools| {
            tools["control"]["stopKey"] == "Ctrl+Alt+Escape"
        });
        let _ = t.run(&key, "press_keys", json!({"keys": "ctrl+alt+escape"}));
        t.until("the end", |tools| tools["control"].is_null());
        t.refused(&key, "list_windows", json!({}), "has stopped this");

        // And with the command, for a desktop without that key.
        t.allow(chat);
        t.run(&key, "list_windows", json!({})).unwrap();
        let stop = Command::new(env!("CARGO_BIN_EXE_core"))
            .args(["--stop-control", "--socket"])
            .arg(t.dir.socket())
            .status();
        assert!(stop.unwrap().success());
        t.refused(&key, "list_windows", json!({}), "has stopped this");
    }

    #[test]
    fn the_own_window_of_skanda_is_left_alone() {
        let Some(mut sway) = Sway::start("") else {
            return;
        };
        let file = sway.terminal("skanda");
        let mut t = Test::start(&sway.env, None);
        let (chat, key) = t.chat();
        t.switch_on();
        t.allow(chat);
        t.front(&key);
        t.run(&key, "take_picture", json!({})).unwrap();
        let own = "Skanda's own window";
        t.refused(&key, "click", json!({"x": 600, "y": 300}), own);
        t.refused(&key, "scroll", json!({"x": 600, "y": 300, "down": 1}), own);
        t.refused(&key, "type_text", json!({"text": "y"}), own);
        t.refused(&key, "press_keys", json!({"keys": "enter"}), own);
        assert_eq!(read(&file), "");

        // While a question waits, nothing is done at all.
        let other = t.chat().1;
        t.send(&other, "list_chats", json!({}));
        t.until("the question", |tools| {
            tools["asks"].as_array().unwrap().len() == 1
        });
        t.refused(&key, "list_windows", json!({}), "asking the user");
    }

    #[test]
    fn it_ends_with_another_chat_the_switch_and_the_chat() {
        let Some(sway) = Sway::start("bindsym Ctrl+Mod1+Escape nop") else {
            return;
        };
        let mut t = Test::start(&sway.env, None);
        let ((one, first), (two, second)) = (t.chat(), t.chat());
        t.switch_on();
        t.allow(one);
        t.run(&first, "list_windows", json!({})).unwrap();
        assert_eq!(
            t.tools()["control"]["stopKey"],
            Value::Null,
            "the user's key stays"
        );
        t.allow(two);
        t.run(&second, "list_windows", json!({})).unwrap();
        assert_eq!(t.tools()["control"]["chat"], two);
        let answers = t.tools()["answers"].clone();
        assert_eq!(answers.as_array().unwrap().len(), 1, "{answers}");

        for on in [false, true] {
            t.w.ok("tools.switch", json!({"group": "computer", "on": on}));
            assert_eq!(t.tools()["control"], Value::Null);
        }
        assert_eq!(t.tools()["answers"], json!([]));
        t.allow(two);
        t.w.ok("chat.close", json!({"chat": two, "force": true}));
        assert_eq!(t.tools()["control"], Value::Null);
    }

    #[test]
    fn a_locked_screen_ends_it() {
        if !there("swaylock") {
            return;
        }
        let Some(mut sway) = Sway::start("") else {
            return;
        };
        sway.terminal("plain");
        let mut t = Test::start(&sway.env, None);
        let (chat, key) = t.chat();
        t.switch_on();
        t.allow(chat);
        t.front(&key);
        sway.client("swaylock", &["-C", "/dev/null", "-c", "000000"]);
        t.until("the end", |tools| tools["control"].is_null());
    }

    #[test]
    fn a_program_in_a_chat_cannot_allow_it() {
        if !there("python3") {
            return;
        }
        let Some(sway) = Sway::start("") else {
            return;
        };
        let mut t = Test::start(&sway.env, None);
        a_chat_cannot_allow(&mut t);
    }

    /// An X server without a screen, and a window on it that notes what it gets.
    struct X {
        _server: Ends,
        env: Vec<(String, String)>,
        name: String,
    }

    #[derive(Default)]
    struct Got {
        text: String,
        clicks: Vec<(u8, i16, i16)>,
    }

    impl X {
        fn start() -> Option<Self> {
            if !there("Xvfb") {
                return None;
            }
            let mut server = Command::new("Xvfb");
            DISPLAY.iter().for_each(|name| {
                server.env_remove(name);
            });
            // The server picks a free number and writes it to its output.
            server.args(["-displayfd", "1", "-screen", "0", "1600x900x24"]);
            server.args(["-nolisten", "tcp"]);
            server.stdout(Stdio::piped()).stderr(Stdio::null());
            let mut server = server.spawn().unwrap();
            let mut number = String::new();
            let out = server.stdout.take().unwrap();
            std::io::BufRead::read_line(&mut std::io::BufReader::new(out), &mut number).unwrap();
            let name = format!(":{}", number.trim());
            assert!(name.len() > 1, "Xvfb did not start");
            Some(Self {
                _server: Ends(server),
                env: vec![("DISPLAY".into(), name.clone())],
                name,
            })
        }

        /// A window at 100,100 of 800 by 600, which turns green at a click.
        fn window(&self, pid: u32) -> Arc<Mutex<Got>> {
            use x11rb::connection::Connection;
            use x11rb::protocol::xproto::*;
            use x11rb::protocol::{Event, xproto};
            use x11rb::wrapper::ConnectionExt as _;
            let (x, screen) = x11rb::connect(Some(&self.name)).unwrap();
            let root = x.setup().roots[screen].root;
            let window = x.generate_id().unwrap();
            let mask = EventMask::KEY_PRESS | EventMask::BUTTON_PRESS | EventMask::EXPOSURE;
            let look = CreateWindowAux::new().background_pixel(0).event_mask(mask);
            let kind = WindowClass::INPUT_OUTPUT;
            x.create_window(24, window, root, 100, 100, 800, 600, 0, kind, 0, &look)
                .unwrap();
            let name = (AtomEnum::WM_NAME, AtomEnum::STRING);
            x.change_property8(PropMode::REPLACE, window, name.0, name.1, b"Target")
                .unwrap();
            let atom = x.intern_atom(false, b"_NET_WM_PID").unwrap().reply();
            let atom = atom.unwrap().atom;
            x.change_property32(PropMode::REPLACE, window, atom, AtomEnum::CARDINAL, &[pid])
                .unwrap();
            x.map_window(window).unwrap();
            x.sync().unwrap();
            let got = std::sync::Arc::new(Mutex::new(Got::default()));
            let notes = got.clone();
            std::thread::spawn(move || {
                while let Ok(event) = x.wait_for_event() {
                    match event {
                        Event::KeyPress(e) => {
                            let map = xproto::get_keyboard_mapping(&x, e.detail, 1).unwrap();
                            let map = map.reply().unwrap().keysyms;
                            let column = usize::from(u16::from(e.state) & 1);
                            let c = match map[column] {
                                0xff0d => '\n',
                                sym @ 0xff00.. if sym < 0x0100_0000 => continue,
                                sym => char::from_u32(sym & 0x00ff_ffff).unwrap(),
                            };
                            notes.lock().unwrap().text.push(c);
                        }
                        Event::ButtonPress(e) => {
                            notes
                                .lock()
                                .unwrap()
                                .clicks
                                .push((e.detail, e.event_x, e.event_y));
                            let green = ChangeWindowAttributesAux::new().background_pixel(0xc800);
                            x.change_window_attributes(window, &green).unwrap();
                            x.clear_area(false, window, 0, 0, 0, 0).unwrap();
                            x.sync().unwrap();
                        }
                        _ => {}
                    }
                }
            });
            got
        }

        /// No key is held by anyone.
        fn all_up(&self) -> bool {
            use x11rb::protocol::xproto::ConnectionExt;
            let (x, _) = x11rb::connect(Some(&self.name)).unwrap();
            let held = x.query_keymap().unwrap().reply().unwrap().keys;
            held.iter().all(|byte| *byte == 0)
        }
    }

    #[test]
    fn under_x11_a_window_is_clicked_typed_into_and_seen() {
        let Some(x) = X::start() else {
            return;
        };
        let got = x.window(1);
        let mut t = Test::start(&x.env, None);
        let (chat, key) = t.chat();
        t.switch_on();
        t.allow(chat);
        let before = dots(&t.run(&key, "take_picture", json!({})).unwrap());
        // 1600 dots are too many, so the picture is smaller than the screen.
        assert_eq!((before.0, before.1), (1500, 843));
        assert!(!green(dot(&before, 400, 400)));
        t.run(&key, "click", json!({"x": 400, "y": 400, "count": 2}))
            .unwrap();
        wait("the clicks", || {
            (got.lock().unwrap().clicks.len() == 2).then_some(())
        });
        // 400 of 1500 is 427 of 1600, and the window begins at 100.
        let (button, left, top) = got.lock().unwrap().clicks[0];
        assert_eq!((button, left, top), (1, 327, 327));
        wait("the green ground", || {
            let after = dots(&t.run(&key, "take_picture", json!({})).unwrap());
            green(dot(&after, 400, 400)).then_some(())
        });
        t.run(&key, "type_text", json!({"text": TEXT})).unwrap();
        wait("the text", || {
            (got.lock().unwrap().text.chars().count() >= TEXT.chars().count()).then_some(())
        });
        assert_eq!(got.lock().unwrap().text, TEXT);
        t.refused(&key, "click", json!({"x": 1500, "y": 0}), "outside");
        // The mark is there, and lets clicks through.
        assert!(!green(dot(&before, 750, 25)) && dot(&before, 750, 25) != [0; 3]);
        let list = t.run(&key, "list_windows", json!({})).unwrap();
        let list = list["content"][0]["text"].as_str().unwrap().to_owned();
        assert!(list.contains("\"title\":\"Target\""), "{list}");

        // A stop in the middle, with the keys let go.
        got.lock().unwrap().text.clear();
        let call = t.send(&key, "type_text", json!({"text": "A".repeat(2000)}));
        wait("some text", || {
            (got.lock().unwrap().text.len() > 20).then_some(())
        });
        t.w.ok("control.stop", json!({}));
        assert!(t.w.said(call).unwrap_err().contains("has stopped this"));
        wait("the keys to be let go", || x.all_up().then_some(()));
        assert!(got.lock().unwrap().text.len() < 2000);
        t.refused(&key, "list_windows", json!({}), "has stopped this");

        t.allow(chat);
        t.until("the stop key", |tools| {
            tools["control"]["stopKey"] == "Ctrl+Alt+Escape"
        });
        let _ = t.run(&key, "press_keys", json!({"keys": "ctrl+alt+escape"}));
        t.until("the end", |tools| tools["control"].is_null());
        t.refused(&key, "list_windows", json!({}), "has stopped this");
        wait("the keys to be let go", || x.all_up().then_some(()));
    }

    #[test]
    fn under_x11_the_own_window_of_skanda_is_left_alone() {
        let Some(x) = X::start() else {
            return;
        };
        // The window that asks the user is this process.
        let got = x.window(std::process::id());
        let mut t = Test::start(&x.env, None);
        let (chat, key) = t.chat();
        t.switch_on();
        t.allow(chat);
        t.run(&key, "take_picture", json!({})).unwrap();
        let own = "Skanda's own window";
        t.refused(&key, "click", json!({"x": 400, "y": 400}), own);
        // Typed text goes where the pointer is, as no window has the keyboard.
        t.run(&key, "move_pointer", json!({"x": 400, "y": 400}))
            .unwrap();
        t.refused(&key, "type_text", json!({"text": "y"}), own);
        let got = got.lock().unwrap();
        assert!(got.text.is_empty() && got.clicks.is_empty());
    }
}

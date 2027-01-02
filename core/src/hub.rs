//! The one place that holds state: chats, folders, connected windows.

mod accounts;
mod calls;
mod control;
mod pulls;
mod talk;
mod workers;

use crate::agent::{self, Agent, Status};
use crate::awake::{Awake, Mode};
use crate::client::{Client, Stream};
use crate::copy::{self, Copy, Kept};
use crate::files;
use crate::proto::{Error, event, json_frame, output_frame};
use crate::pull;
use crate::rules::{Join, PATHS};
use crate::shell::{self, Pty};
use crate::store::{More, Quick, Record, Store};
use crate::term::{Replay, Report, Scanner, report};
use crate::{os, rules, tools};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const PROTOCOL: u64 = 1;
/// A command longer than this is stored cut short.
const COMMAND_LIMIT: usize = 8 << 10;

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct CopyInfo {
    /// The folder in the copy that stands for the chat's folder.
    folder: String,
    files_changed: usize,
    ready: bool,
}

/// `Chat` of PROTOCOL.md.
#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Info {
    id: u32,
    order: u32,
    key: String,
    title: String,
    title_set: bool,
    folder: String,
    cwd: String,
    agent: Option<&'static str>,
    status: &'static str,
    untouched: bool,
    copy: Option<CopyInfo>,
    load: Option<u8>,
    created_at: i64,
    last_used_at: i64,
    orchestrator: bool,
    parent: Option<String>,
    accounts: BTreeMap<String, String>,
    account: Option<String>,
    limited: bool,
    view: &'static str,
}

struct Chat {
    /// `folder` here is the current folder of the shell.
    record: Record,
    listed: String,
    /// Its place among the open chats: its id until the user moves it.
    order: u32,
    touched: bool,
    exited: bool,
    /// The shell integration has reported from this shell.
    integrated: bool,
    /// A reported command has not come back to the prompt yet.
    running: bool,
    /// A window has been sent this chat before.
    viewed: bool,
    /// The agent in front of the shell.
    agent: Option<Agent>,
    /// The user has to say whether its agent may use a tool.
    asks: bool,
    /// The account its agent was started with, whatever is set for the next start.
    account: Option<String>,
    /// A usage limit has stopped its agent, which has done nothing since.
    limited: bool,
    /// Files changed in its separate copy, when last looked at.
    changed_files: usize,
    /// Percent of the whole processor, while it is heavy and steady.
    load: Option<u8>,
    /// Typed at the first prompt.
    first: Option<String>,
    /// What is said there, when it is shown as a talk.
    talk: Option<talk::Talk>,
    /// A saved entry that goes in at the first prompt.
    waiting: Option<Quick>,
    /// For an Orchestrator and its workers.
    crew: workers::Crew,
    /// What its agent did on the desktop.
    seen: control::Seen,
    nonce: String,
    size: (u16, u16),
    pty: Pty,
    scanner: Scanner,
    replay: Replay,
    viewers: BTreeSet<u64>,
    /// What the windows were last told.
    sent: Option<Info>,
}

impl Chat {
    fn info(&self, id: u32) -> Info {
        Info {
            id,
            order: self.order,
            key: self.record.key.clone(),
            title: self.record.title.clone(),
            title_set: self.record.title_set,
            folder: self.listed.clone(),
            cwd: self.record.folder.clone(),
            agent: self.agent.as_ref().map(|a| a.id),
            status: match &self.agent {
                _ if self.exited => "exited",
                _ if self.asks => "needs_you",
                Some(agent) => agent.status.name(),
                None => "shell",
            },
            untouched: !self.touched,
            copy: self.record.more.copy.as_ref().map(|copy| CopyInfo {
                folder: copy.shows(&self.listed),
                files_changed: self.changed_files,
                ready: self.changed_files > 0 && !self.agent_at_work(),
            }),
            load: self.load,
            created_at: self.record.created_at,
            last_used_at: self.record.at,
            orchestrator: self.record.more.orchestrator,
            parent: self.record.more.parent.clone(),
            accounts: self.record.more.accounts.clone(),
            account: self.account.clone(),
            limited: self.limited,
            view: if self.record.more.talk {
                "talk"
            } else {
                "terminal"
            },
        }
    }

    fn agent_at_work(&self) -> bool {
        self.agent.as_ref().is_some_and(|a| a.status.at_work())
    }

    /// The shell cannot say where it is: it never does, or a command such as
    /// `cd app && claude` keeps it from the prompt.
    fn folder_unsaid(&self) -> bool {
        !self.integrated || self.running
    }

    /// Closing it now would stop something the user started.
    fn busy(&self) -> bool {
        self.touched && !self.exited && (self.running || self.pty.busy())
    }

    fn replay_frame(&mut self, id: u32) -> Vec<u8> {
        let bytes = self.replay.snapshot(&self.scanner, self.viewed);
        self.viewed = true;
        output_frame(id, &bytes)
    }
}

struct State {
    store: Store,
    chats: BTreeMap<u32, Chat>,
    clients: BTreeMap<u64, Arc<Client>>,
    last_chat: u32,
    last_client: u64,
    main_folder: Option<String>,
    pinned: Vec<String>,
    joined: Vec<Join>,
    awake: Awake,
    home: String,
    hostname: String,
    scripts: PathBuf,
    socket: PathBuf,
    /// Where separate copies are made.
    copies: PathBuf,
    /// Where the pipes of talks are.
    talks: PathBuf,
    hub: Weak<Hub>,
    accounts: accounts::Accounts,
    tools: calls::Desk,
    control: control::Control,
    /// Events waiting until the response to the current request is queued.
    events: Vec<Value>,
    /// Chats, by key, whose programs were told to end and may still run, and how
    /// often: one can be stopped and then closed.
    ending: BTreeMap<String, usize>,
    stopping: bool,
}

pub struct Hub {
    state: Mutex<State>,
    pulls: pull::Looks,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn complain(result: rusqlite::Result<()>) {
    if let Err(e) = result {
        eprintln!("core: database: {e}");
    }
}

fn text<'a>(params: &'a Value, name: &str) -> Result<&'a str, Error> {
    params[name]
        .as_str()
        .ok_or_else(|| Error::invalid(format!("{name} must be a string")))
}

fn title<'a>(params: &'a Value, name: &str) -> Result<&'a str, Error> {
    let title = text(params, name)?.trim();
    if title.is_empty() || title.chars().count() > 200 || title.contains(char::is_control) {
        return Err(Error::invalid(format!(
            "{name} must be 1 to 200 printable characters"
        )));
    }
    Ok(title)
}

fn flag(params: &Value, name: &str) -> Result<bool, Error> {
    params[name]
        .as_bool()
        .ok_or_else(|| Error::invalid(format!("{name} must be true or false")))
}

fn chat_id(params: &Value) -> Result<u32, Error> {
    params["chat"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(|| Error::invalid("chat must be a chat id"))
}

fn size(params: &Value) -> Result<(u16, u16), Error> {
    let side = |name: &str| {
        params[name]
            .as_u64()
            .filter(|n| (1..=1000).contains(n))
            .map(|n| n as u16)
            .ok_or_else(|| Error::invalid(format!("{name} must be from 1 to 1000")))
    };
    Ok((side("cols")?, side("rows")?))
}

fn path(params: &Value, name: &str) -> Result<String, Error> {
    PATHS
        .normalize(text(params, name)?)
        .ok_or_else(|| Error::invalid(format!("{name} must be an absolute path")))
}

fn existing(path: String) -> Result<String, Error> {
    if Path::new(&path).is_dir() {
        Ok(path)
    } else {
        Err(Error::new("not_found", "no such folder"))
    }
}

fn git_failed(e: std::io::Error) -> Error {
    Error::new("failed", e.to_string())
}

fn answer(id: &Value, result: Result<Value, Error>) -> Vec<u8> {
    json_frame(&match result {
        Ok(result) => json!({ "id": id, "result": result }),
        Err(e) => json!({ "id": id, "error": { "code": e.code, "message": e.message } }),
    })
}

fn no_chat() -> Error {
    Error::new("not_found", "no such chat")
}

fn unmarked() -> Error {
    Error::new("unmarked", "this program runs each line as it arrives")
}

impl State {
    fn chat(&mut self, id: u32) -> Result<&mut Chat, Error> {
        self.chats.get_mut(&id).ok_or_else(no_chat)
    }

    fn info(&self, id: u32) -> Result<Value, Error> {
        let info = self.chats.get(&id).ok_or_else(no_chat)?.info(id);
        Ok(json!(info))
    }

    fn view(&self) -> Value {
        let chats: Vec<Info> = self.chats.iter().map(|(&id, c)| c.info(id)).collect();
        json!({
            "mainFolder": self.main_folder, "pinned": self.pinned, "joined": self.joined,
            "chats": chats, "home": self.home, "awake": self.awake.view(),
            "tools": self.tools_view(), "accounts": self.accounts_view(),
        })
    }

    /// The folders whose files a window may see: those that are pinned, those of
    /// the open chats, and their separate copies.
    fn shown_folders(&self) -> Vec<String> {
        let chats = self.chats.values().flat_map(|c| {
            let copy = c.record.more.copy.as_ref().map(|copy| copy.path.clone());
            [Some(c.listed.clone()), copy]
        });
        let pinned = self.pinned.iter().cloned();
        pinned.chain(chats.flatten()).collect()
    }

    /// Counts the changes in the separate copy of a chat, on a thread of its own.
    fn recount(&self, hub: &Arc<Hub>, id: u32) {
        if let Some(chat) = self.chats.get(&id).filter(|c| c.record.more.copy.is_some()) {
            let (hub, key) = (hub.clone(), chat.record.key.clone());
            thread::spawn(move || hub.look_at_copy(&key));
        }
    }

    /// The chat with this key, when its copy is still the given one.
    fn with_copy(&mut self, key: &str, copy: &Copy) -> Option<(u32, &mut Chat)> {
        let mut chats = self.chats.iter_mut();
        let (&id, chat) = chats.find(|(_, c)| c.record.key == key)?;
        (chat.record.more.copy.as_ref() == Some(copy)).then_some((id, chat))
    }

    /// Whether something may still change files in the copy of a chat, or is
    /// about to go on there.
    fn works_in_copy(&self, key: &str) -> bool {
        let wanted = |c: &Chat| c.agent.is_some() || c.first.is_some() || c.record.more.live;
        let mut chats = self.chats.values();
        self.ending.contains_key(key) || chats.any(|c| c.record.key == key && wanted(c))
    }

    fn relist(&mut self) {
        let open: Vec<String> = self
            .chats
            .values()
            .map(|c| c.record.home().to_owned())
            .collect();
        let open: Vec<&str> = open.iter().map(String::as_str).collect();
        for chat in self.chats.values_mut() {
            let main = self.main_folder.as_deref();
            let home = chat.record.home();
            chat.listed = PATHS
                .named(home, &self.joined)
                .unwrap_or_else(|| PATHS.listing(home, main, &self.pinned, &open));
        }
        self.list_workers_with_theirs();
    }

    fn broadcast(&self, value: &Value) {
        let frame = json_frame(value);
        for client in self.clients.values() {
            if client.greeted.load(Ordering::Relaxed) && !client.quiet.load(Ordering::Relaxed) {
                client.push_control(frame.clone());
            }
        }
    }

    /// Sends waiting events, then every chat that changed. A new time of last
    /// use alone is not a change worth sending.
    fn publish(&mut self) {
        self.follow_workers();
        self.follow_control();
        for e in std::mem::take(&mut self.events) {
            self.broadcast(&e);
        }
        self.relist();
        let mut updates = Vec::new();
        for (&id, chat) in &mut self.chats {
            let info = chat.info(id);
            let same = chat.sent.as_ref().is_some_and(|old| {
                Info {
                    last_used_at: info.last_used_at,
                    ..old.clone()
                } == info
            });
            if !same {
                updates.push(event("chat.updated", json!({ "chat": info })));
                chat.sent = Some(info);
            }
        }
        for update in &updates {
            self.broadcast(update);
        }
        // Every change of what an agent does comes by here.
        let running = self.chats.values().filter(|c| !c.exited);
        let agents = running.filter_map(|c| c.agent.as_ref().map(|a| a.status));
        self.awake.follow(&self.hub, agents);
    }

    fn awake_changed(&mut self) {
        let data = json!({ "awake": self.awake.view() });
        self.events.push(event("awake.updated", data));
    }

    fn save(&mut self, id: u32) {
        if let Some(chat) = self.chats.get(&id) {
            complain(self.store.save_chat(&chat.record, chat.touched));
        }
    }

    fn open_chat(
        &mut self,
        hub: &Arc<Hub>,
        mut record: Record,
        touched: bool,
        size: (u16, u16),
        first: Option<String>,
    ) -> Result<u32, Error> {
        let id = self
            .last_chat
            .checked_add(1)
            .ok_or_else(|| Error::new("internal", "out of ids"))?;
        let nonce = self.store.uuid()?;
        let pty = Pty::spawn(hub, id, &self.scripts, &record, size, &nonce, &self.socket)?;
        record.more.place = id;
        // Control of the desktop ends with the chat and with the core.
        let permits = &mut record.more.tools;
        permits.retain(|group, permit| *group != tools::COMPUTER.id || !permit.allow);
        // The user has another shell now.
        record.more.talk &= shell::takes_pipes();
        if let Err(e) = self.store.save_chat(&record, touched) {
            pty.kill();
            return Err(e.into());
        }
        self.last_chat = id;
        let chat = Chat {
            listed: record.folder.clone(),
            order: id,
            record,
            touched,
            exited: false,
            integrated: false,
            running: false,
            viewed: false,
            agent: None,
            asks: false,
            account: None,
            limited: false,
            changed_files: 0,
            load: None,
            first,
            talk: None,
            waiting: None,
            crew: workers::Crew::default(),
            seen: control::Seen::default(),
            nonce,
            size,
            pty,
            scanner: Scanner::default(),
            replay: Replay::default(),
            viewers: BTreeSet::new(),
            sent: None,
        };
        self.chats.insert(id, chat);
        self.open_talk(hub, id)?;
        self.relist();
        self.recount(hub, id);
        Ok(id)
    }

    fn new_chat(
        &mut self,
        hub: &Arc<Hub>,
        folder: String,
        size: (u16, u16),
    ) -> Result<Value, Error> {
        let record = Record {
            key: self.store.uuid()?,
            title: "Shell".into(),
            title_set: false,
            folder: existing(folder)?,
            created_at: now(),
            at: now(),
            more: More::default(),
        };
        let id = self.open_chat(hub, record, false, size, None)?;
        self.info(id)
    }

    /// Takes a chat off the list: into the history if it was touched.
    fn retire(&mut self, id: u32) -> Option<JoinHandle<()>> {
        self.save(id);
        let chat = self.chats.remove(&id)?;
        self.end_calls(|call| call.chat == id, "The chat was closed.");
        complain(self.store.close_chat(&chat.record.key, now()));
        self.discard(id);
        self.events
            .push(event("chat.removed", json!({ "chat": id })));
        if chat.touched {
            self.events.push(event("history.changed", json!({})));
        }
        let programs = chat.pty.kill();
        // The next start looks at it otherwise: nothing waits for Git at the end.
        let look = chat.record.more.copy.is_some() && !self.stopping;
        let Some(hub) = self.hub.upgrade().filter(|_| look) else {
            return programs;
        };
        let key = chat.record.key;
        *self.ending.entry(key.clone()).or_default() += 1;
        Some(thread::spawn(move || hub.ended(&key, programs)))
    }

    /// Nothing that waits for a window is about this chat any more.
    fn discard(&self, id: u32) {
        for client in self.clients.values() {
            client.discard(Stream::Terminal(id));
            client.discard(Stream::Talk(id));
        }
    }

    /// Ends the shell of a chat that the next start opens again, as after a
    /// restart of the computer. One that was never used leaves no trace.
    fn put_down(&mut self, id: u32) -> Option<JoinHandle<()>> {
        if !self.chats.get(&id)?.touched {
            return self.retire(id);
        }
        self.save(id);
        // Off the list first: the prompt that shows once its agent is gone
        // must not count as the user leaving that agent.
        let chat = self.chats.remove(&id)?;
        self.discard(id);
        self.events
            .push(event("chat.removed", json!({ "chat": id })));
        chat.pty.kill()
    }

    fn set_cwd(&mut self, id: u32, to: &str) {
        let Ok(chat) = self.chat(id) else { return };
        match PATHS.normalize(to) {
            Some(to) if to != chat.record.folder && Path::new(&to).is_dir() => {
                chat.record.folder = to;
                self.save(id);
            }
            _ => {}
        }
    }

    fn shell_report(&mut self, hub: &Arc<Hub>, id: u32, report: Report) {
        let hostname = self.hostname.clone();
        let Ok(chat) = self.chat(id) else { return };
        match report {
            Report::Prompt { cwd } => {
                chat.integrated = true;
                let ran = std::mem::replace(&mut chat.running, false);
                let left = chat.agent.take().is_some();
                (chat.account, chat.limited) = (None, false);
                if chat.talk.is_some() {
                    let first = chat.first.take();
                    // Another prompt may show before the agent has started.
                    if first.is_none() && ran && std::mem::take(&mut chat.record.more.live) {
                        self.save(id);
                    }
                    self.talk_prompt(id, first, ran);
                } else if let Some(mut first) = chat.first.take() {
                    first.push('\r');
                    let hub = hub.clone();
                    // Once the prompt stands, or the line would show twice.
                    thread::spawn(move || {
                        thread::sleep(Duration::from_millis(150));
                        if let Some(chat) = hub.lock().chats.get(&id) {
                            chat.pty.write(first.into_bytes());
                        }
                    });
                } else if std::mem::take(&mut chat.record.more.live) {
                    self.save(id);
                }
                self.put_in_soon(hub, id, Duration::from_millis(150));
                self.set_cwd(id, &cwd);
                if left {
                    self.recount(hub, id);
                }
            }
            Report::Command(mut command) => {
                chat.touched = true;
                chat.running = true;
                // One that is there already was quicker than this report.
                if chat.agent.is_none() {
                    chat.agent = rules::command_agent(&command).map(Agent::new);
                }
                chat.record.at = now();
                if chat.talk.is_none() && rules::stores_command(&command) {
                    let mut end = command.len().min(COMMAND_LIMIT);
                    while !command.is_char_boundary(end) {
                        end -= 1;
                    }
                    command.truncate(end);
                    if let Some(title) =
                        rules::command_title(&command).filter(|_| !chat.record.title_set)
                    {
                        chat.record.title = title;
                    }
                    let r = &chat.record;
                    let (key, folder, at) = (r.key.clone(), r.folder.clone(), r.at);
                    complain(self.store.add_command(&key, &folder, at, &command));
                }
                self.save(id);
            }
            // From a remote shell it would name a folder on another machine.
            Report::Folder { host, path } => {
                let here =
                    host.is_empty() || host == "localhost" || host.eq_ignore_ascii_case(&hostname);
                if !chat.integrated && here {
                    self.set_cwd(id, &path);
                }
            }
        }
    }

    /// What a hook of an agent says. See `agent.rs`.
    fn agent_report(&mut self, hub: &Arc<Hub>, p: &Value) -> Result<Value, Error> {
        let (key, event) = (text(p, "key")?, text(p, "event")?);
        let main = self.main_folder.clone();
        let chats = self.chats.iter_mut();
        let (&id, chat) = chats
            .into_iter()
            .find(|(_, c)| c.record.key == key && !c.exited)
            .ok_or_else(no_chat)?;
        let helper = p["helper"].as_bool().unwrap_or(false);
        let agent = chat.agent.get_or_insert_with(|| Agent::new("claude"));
        let status = agent.status;
        agent.event(event, p["tool"].as_str().unwrap_or_default(), helper);
        // A talk is followed by what is said in it.
        if chat.talk.is_some() {
            agent.status = status;
        }
        let stopped = !agent.status.at_work();
        if !helper {
            let worker = chat.record.more.parent.is_some();
            let answer = p["answer"].as_str().filter(|_| worker);
            chat.crew.heard(event, answer);
        }
        let mut more = chat.record.more.clone();
        // A conversation without a word in it cannot be brought back.
        // "fork" is one that goes on with another account.
        let old = p["source"] == "resume" || p["source"] == "fork";
        let resumed = event == "SessionStart" && old;
        if event == "UserPromptSubmit" || resumed {
            more.agent = Some("claude".into());
            more.session = p["session"].as_str().map(str::to_owned);
            more.transcript = p["transcript"].as_str().map(str::to_owned);
            more.live = true;
        }
        if event != "SessionStart" && !helper {
            let cwd = p["cwd"].as_str().and_then(|cwd| PATHS.normalize(cwd));
            // Work in a copy counts for the folder it was made of.
            let cwd = cwd.map(|cwd| match &more.copy {
                Some(copy) if PATHS.within(&cwd, &copy.path) => copy.folder.clone(),
                _ => cwd,
            });
            // One started at the main folder belongs to where it goes.
            let at_main = |home: &str| main.as_deref().is_some_and(|m| PATHS.same(home, m));
            if let Some(cwd) = cwd
                && more.home.as_deref().is_none_or(at_main)
            {
                // The shell's own name for that folder, which may be a link.
                let shell = &chat.record.folder;
                let same = std::fs::canonicalize(shell).ok() == std::fs::canonicalize(&cwd).ok();
                more.home = Some(if same { shell.clone() } else { cwd });
            }
        }
        if more != chat.record.more {
            chat.record.more = more;
            self.save(id);
        }
        if stopped {
            self.recount(hub, id);
        }
        if !helper {
            self.follow_limit(hub, id, event, p);
        }
        if event == "SessionStart" {
            self.hand_over(hub, id, p["cwd"].as_str().unwrap_or_default());
        }
        Ok(json!({}))
    }

    fn attach(
        &mut self,
        hub: &Arc<Hub>,
        client: &Client,
        request: &Value,
        p: &Value,
    ) -> Result<(), Error> {
        let (id, to) = (chat_id(p)?, size(p)?);
        let chat = self.chat(id)?;
        client.push_control(json_frame(
            &json!({ "id": request, "result": { "chat": id } }),
        ));
        let frame = chat.replay_frame(id);
        client.push_replay(Stream::Terminal(id), frame);
        chat.viewers.insert(client.id);
        chat.record.at = now();
        // A full-screen program redraws only when the size changes, so an
        // unchanged size is changed for a moment.
        if chat.size == to && chat.scanner.alternate_screen() {
            chat.pty.resize(to.0, if to.1 > 1 { to.1 - 1 } else { 2 });
            let hub = hub.clone();
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(30));
                if let Some(chat) = hub.lock().chats.get(&id) {
                    chat.pty.resize(chat.size.0, chat.size.1);
                }
            });
        } else {
            chat.pty.resize(to.0, to.1);
        }
        chat.size = to;
        self.save(id);
        Ok(())
    }

    /// Every request except `chat.attach`, `tool.call` and `core.shutdown`.
    fn call(
        &mut self,
        hub: &Arc<Hub>,
        client: &Client,
        method: &str,
        p: &Value,
    ) -> Result<Value, Error> {
        match method {
            "hello" => {
                if p["protocol"].as_u64() != Some(PROTOCOL) {
                    return Err(Error::new(
                        "unsupported_protocol",
                        "this core speaks protocol 1",
                    ));
                }
                client.greeted.store(true, Ordering::Relaxed);
                client.quiet.store(p["events"] == false, Ordering::Relaxed);
                Ok(json!({ "protocol": PROTOCOL, "version": env!("CARGO_PKG_VERSION") }))
            }
            "state.get" => Ok(self.view()),
            "settings.setMainFolder" => {
                let folder = existing(path(p, "path")?)?;
                self.store.set_main_folder(&folder)?;
                self.main_folder = Some(folder);
                self.relist();
                Ok(self.view())
            }
            "settings.setAwake" => {
                let mode = Mode::named(text(p, "mode")?)
                    .ok_or_else(|| Error::invalid("mode must be never, working or always"))?;
                self.store.set_awake(mode.name())?;
                self.awake.choose(&self.hub, mode);
                self.awake_changed();
                Ok(json!({ "awake": self.awake.view() }))
            }
            "chat.create" => {
                let folder = if p["folder"].is_null() {
                    self.main_folder
                        .clone()
                        .unwrap_or_else(|| self.home.clone())
                } else {
                    path(p, "folder")?
                };
                self.new_chat(hub, folder, size(p)?)
            }
            "folder.open" => {
                let (folder, size) = (path(p, "path")?, size(p)?);
                let chats = self.chats.iter();
                let chats =
                    chats.map(|(&id, c)| (id, c.record.folder.as_str(), c.touched, c.exited));
                match PATHS.reusable(chats, &folder) {
                    Some(id) => self.info(id),
                    None => self.new_chat(hub, folder, size),
                }
            }
            "chat.seen" => {
                if let Some(agent) = &mut self.chat(chat_id(p)?)?.agent
                    && agent.status == Status::Finished
                {
                    agent.status = Status::Idle;
                }
                Ok(json!({}))
            }
            "agent.report" => self.agent_report(hub, p),
            "agent.account" => self.account_for(p),
            "chat.setAccount" => self.set_account(p),
            "chat.setView" => self.set_view(p),
            "talk.attach" | "talk.detach" | "talk.older" | "talk.send" | "talk.answer"
            | "talk.interrupt" => self.talk_call(client, method, p),
            "account.add" | "account.rename" | "account.remove" | "account.choose"
            | "account.switch" | "account.open" => self.account_call(hub, method, p),
            "chat.detach" => {
                let id = chat_id(p)?;
                self.chat(id)?.viewers.remove(&client.id);
                client.discard(Stream::Terminal(id));
                Ok(json!({}))
            }
            "chat.resize" => {
                let (id, to) = (chat_id(p)?, size(p)?);
                let chat = self.chat(id)?;
                chat.size = to;
                chat.pty.resize(to.0, to.1);
                Ok(json!({}))
            }
            "chat.rename" => {
                let id = chat_id(p)?;
                let title = title(p, "title")?;
                let chat = self.chat(id)?;
                chat.record.title = title.to_owned();
                chat.record.title_set = true;
                self.save(id);
                self.info(id)
            }
            "chat.reorder" => {
                let ids: Vec<u32> = serde_json::from_value(p["chats"].clone())
                    .map_err(|_| Error::invalid("chats must be a list of chat ids"))?;
                if ids.iter().collect::<BTreeSet<_>>().len() != ids.len() {
                    return Err(Error::invalid("chats must name each chat once"));
                }
                // The named chats share out the places they already have, so
                // that no other chat moves.
                let mut places = Vec::with_capacity(ids.len());
                for &id in &ids {
                    places.push(self.chat(id)?.order);
                }
                places.sort_unstable();
                for (&id, place) in ids.iter().zip(places) {
                    let chat = self.chat(id)?;
                    chat.order = place;
                    chat.record.more.place = place;
                    self.save(id);
                }
                Ok(json!({}))
            }
            "chat.close" => {
                let id = chat_id(p)?;
                let force = !p["force"].is_null() && flag(p, "force")?;
                if !force && (self.chat(id)?.busy() || !self.at_work_for(id).is_empty()) {
                    return Err(Error::new("busy", "something is still running"));
                }
                if p["workers"] == "stop" {
                    self.stop_workers(hub, id);
                }
                self.retire(id);
                Ok(json!({}))
            }
            "orchestrator.start" => {
                let (folder, size) = (path(p, "folder")?, size(p)?);
                self.start_orchestrator(hub, folder, size)
            }
            "workers.stop" => {
                let id = chat_id(p)?;
                self.chat(id)?;
                self.stop_workers(hub, id);
                Ok(json!({}))
            }
            "folder.pin" | "folder.unpin" | "folder.reorder" => self.pin(method, p),
            "folder.join" | "folder.split" => self.join(method, p),
            "tool.list" | "tool.cancel" | "tool.answer" | "tools.offer" | "tools.permit"
            | "tools.switch" => self.tools_call(client, method, p),
            "control.stop" | "control.actions" => self.control_call(method, p),
            "quick.list" | "quick.save" | "quick.remove" | "quick.reorder" => self.quick(method, p),
            "quick.run" => self.run_quick(hub, p),
            "pull.send" => self.send_to_agent(hub, p),
            "history.list" => self.history(p),
            "history.open" => {
                let (key, size) = (text(p, "key")?, size(p)?);
                if let Some((&id, _)) = self.chats.iter().find(|(_, c)| c.record.key == key) {
                    return self.info(id);
                }
                let mut record = self
                    .store
                    .history_item(key)?
                    .ok_or_else(|| Error::new("not_found", "no such history entry"))?;
                record.folder = existing(record.folder)?;
                record.at = now();
                // Touched, so that closing it again puts it back.
                let first = accounts::resume(&record.more);
                record.more.live = first.is_some();
                let id = self.open_chat(hub, record, true, size, first)?;
                self.store.remove_history(key)?;
                self.events.push(event("history.changed", json!({})));
                self.info(id)
            }
            _ => Err(Error::new("unknown_method", "no such method")),
        }
    }

    fn pin(&mut self, method: &str, p: &Value) -> Result<Value, Error> {
        let mut pinned = self.pinned.clone();
        match method {
            "folder.pin" => {
                let folder = existing(path(p, "path")?)?;
                if !pinned.iter().any(|x| PATHS.same(x, &folder)) {
                    pinned.push(folder);
                }
            }
            "folder.unpin" => {
                let folder = path(p, "path")?;
                pinned.retain(|x| !PATHS.same(x, &folder));
            }
            _ => {
                pinned = serde_json::from_value(p["pinned"].clone())
                    .map_err(|_| Error::invalid("pinned must be a list of paths"))?;
                if !rules::is_reorder(&pinned, &self.pinned) {
                    return Err(Error::invalid(
                        "pinned must hold the same folders in a new order",
                    ));
                }
            }
        }
        if pinned != self.pinned {
            self.store.set_pins(&pinned)?;
            self.pinned = pinned;
            self.events
                .push(event("pinned.updated", json!({ "pinned": self.pinned })));
        }
        Ok(json!({ "pinned": self.pinned }))
    }

    /// Puts a folder into another one, or takes it out. Only ever by hand.
    fn join(&mut self, method: &str, p: &Value) -> Result<Value, Error> {
        let folder = path(p, "path")?;
        let joined = if method == "folder.join" {
            PATHS
                .join(&self.joined, &folder, &path(p, "into")?)
                .ok_or_else(|| Error::invalid("a folder cannot be put into itself"))?
        } else {
            PATHS.split_off(&self.joined, &folder)
        };
        if joined != self.joined {
            self.store.set_joined(&joined)?;
            self.joined = joined;
            self.events
                .push(event("joined.updated", json!({ "joined": self.joined })));
        }
        Ok(json!({ "joined": self.joined }))
    }

    fn history(&mut self, p: &Value) -> Result<Value, Error> {
        let scopes = PATHS.together(&path(p, "folder")?, &self.joined);
        let query = if p["query"].is_null() {
            ""
        } else {
            text(p, "query")?
        };
        let limit = match &p["limit"] {
            Value::Null => 200,
            n => n
                .as_u64()
                .filter(|n| (1..=1000).contains(n))
                .ok_or_else(|| Error::invalid("limit must be from 1 to 1000"))?,
        };
        let commands = if query.is_empty() {
            HashMap::new()
        } else {
            self.store.commands_with(query)?
        };
        let items: Vec<Value> = self
            .store
            .history()?
            .into_iter()
            .filter_map(|r| {
                let listed = |query| {
                    let mut scopes = scopes.iter();
                    scopes.any(|s| PATHS.in_history(r.home(), &r.title, s, query, &self.home))
                };
                if listed(query) {
                    return Some((r, None));
                }
                // Not by its name or folder; perhaps by what was run in it.
                let command = commands.get(&r.key).filter(|_| listed(""))?.clone();
                Some((r, Some(command)))
            })
            .take(limit as usize)
            .map(|(r, command)| {
                let agent = r.more.agent.as_ref().filter(|_| r.more.session.is_some());
                json!({ "command": command, "key": r.key, "title": r.title, "folder": r.home(),
                        "agent": agent, "closedAt": r.at, "outside": false })
            })
            .collect();
        Ok(Value::Array(items))
    }

    /// The saved commands and prompts. With a folder, only those of it.
    fn quick(&mut self, method: &str, p: &Value) -> Result<Value, Error> {
        let mut all = self.store.quick()?;
        let quick_id = || p["id"].as_i64().filter(|&id| id > 0);
        let no_id = || Error::invalid("id must be the id of an entry");
        let answer = match method {
            "quick.list" => {
                if !p["folder"].is_null() {
                    let folder = path(p, "folder")?;
                    all.retain(|e| PATHS.offers(&folder, e.folder.as_deref(), &self.joined));
                }
                return Ok(json!(all));
            }
            "quick.save" => {
                let name = title(p, "name")?;
                let mut entry = Quick {
                    id: match p["id"] {
                        Value::Null => 0,
                        _ => quick_id().ok_or_else(no_id)?,
                    },
                    name: name.to_owned(),
                    text: rules::quick_text(text(p, "text")?).ok_or_else(|| {
                        Error::invalid("text must be lines and tabs, and not too long")
                    })?,
                    folder: match p["folder"] {
                        Value::Null => None,
                        _ => Some(path(p, "folder")?),
                    },
                    run: flag(p, "run")?,
                };
                if !self.store.save_quick(&mut entry)? {
                    return Err(Error::new("not_found", "no such entry"));
                }
                json!(entry)
            }
            "quick.remove" => {
                self.store.remove_quick(quick_id().ok_or_else(no_id)?)?;
                json!({})
            }
            _ => {
                let ids: Vec<i64> = serde_json::from_value(p["ids"].clone())
                    .map_err(|_| Error::invalid("ids must be a list of ids"))?;
                let mut given = ids.clone();
                let mut there: Vec<i64> = all.iter().map(|e| e.id).collect();
                given.sort_unstable();
                there.sort_unstable();
                if given != there {
                    return Err(Error::invalid("ids must name each entry once"));
                }
                self.store.order_quick(&ids)?;
                json!({})
            }
        };
        let quick = self.store.quick()?;
        self.events
            .push(event("quick.updated", json!({ "quick": quick })));
        Ok(answer)
    }

    /// Runs an entry in a chat, or in a new chat of a folder.
    fn run_quick(&mut self, hub: &Arc<Hub>, p: &Value) -> Result<Value, Error> {
        let mut all = self.store.quick()?.into_iter();
        let entry = all
            .find(|e| p["id"].as_i64() == Some(e.id))
            .ok_or_else(|| Error::new("not_found", "no such entry"))?;
        if !p["chat"].is_null() {
            let id = chat_id(p)?;
            self.put_in(hub, id, &entry.text, entry.run)?;
            return self.info(id);
        }
        let mut folder = path(p, "folder")?;
        // One for a folder further in, or put together with this one, runs there.
        if let Some(own) = &entry.folder
            && !PATHS.within(&folder, own)
        {
            folder = own.clone();
        }
        let size = size(p)?;
        // Nothing would keep its lines apart, and no prompt will be reported.
        let reports = shell::reports_prompts();
        if !reports && entry.text.contains('\n') {
            return Err(unmarked());
        }
        let info = self.new_chat(hub, folder, size)?;
        let id = self.last_chat;
        self.chat(id)?.waiting = Some(entry);
        if !reports {
            self.put_in_soon(hub, id, Duration::from_secs(1));
        }
        Ok(info)
    }

    /// Puts the entry a new chat waits for in, once its prompt stands.
    fn put_in_soon(&mut self, hub: &Arc<Hub>, id: u32, after: Duration) {
        let Some(entry) = self.chats.get_mut(&id).and_then(|c| c.waiting.take()) else {
            return;
        };
        let hub = hub.clone();
        thread::spawn(move || {
            thread::sleep(after);
            let mut state = hub.lock();
            // The window asks the user, as it does before such a paste.
            if state
                .put_in(&hub, id, &entry.text, entry.run)
                .is_err_and(|e| e.code == "unmarked")
            {
                let data = json!({ "chat": id, "text": entry.text });
                state.events.push(event("quick.held", data));
            }
            state.publish();
        });
    }

    /// Puts a text into a chat, marked as pasted where the program in front asks
    /// for that. Enter follows only for one that is to `run`, at a prompt the
    /// shell has reported, or with an agent that asks nothing: what else is in
    /// front, such as an editor or a question, only gets the text.
    fn put_in(&mut self, hub: &Arc<Hub>, id: u32, text: &str, run: bool) -> Result<(), Error> {
        let chat = self.chat(id)?;
        if chat.exited {
            return Err(Error::new("not_found", "this chat has ended"));
        }
        if let Some(talk) = &chat.talk {
            // Where the user writes is a thing of the window.
            if !run {
                return Err(Error::new("talk", "the window has to put this in"));
            }
            if talk.asks() {
                return Err(Error::new("busy", "Claude Code is asking something"));
            }
            return self.say(id, text);
        }
        let prompt = chat.agent.is_none() && chat.integrated && !chat.running && !chat.pty.busy();
        let agent = chat.agent.as_ref();
        let enter = run && agent.map_or(prompt, |a| a.status != Status::NeedsYou);
        let marked = chat.scanner.marks_pastes();
        // Unmarked, each line runs as it arrives. A shell may, when it is to run.
        if !marked && text.contains('\n') && !(enter && prompt) {
            return Err(unmarked());
        }
        // A terminal sends the lines of a paste ended as Enter is.
        let text = text.replace('\n', "\r");
        let bytes = if marked {
            format!("\x1b[200~{text}\x1b[201~")
        } else {
            text
        };
        self.typed(id, bytes.into_bytes());
        if enter {
            let hub = hub.clone();
            // Apart from the paste, or some agents take it for a part of it.
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(150));
                let mut state = hub.lock();
                let agent = state.chats.get(&id).and_then(|c| c.agent.as_ref());
                // It may have asked something meanwhile, which Enter would answer.
                let asks = agent.is_some_and(|a| a.status == Status::NeedsYou);
                if !asks && state.typed(id, b"\r".to_vec()) {
                    state.publish();
                }
            });
        }
        Ok(())
    }

    /// Sends input to a shell. `true` when the chat has changed by it.
    fn typed(&mut self, id: u32, data: Vec<u8>) -> bool {
        let Ok(chat) = self.chat(id) else {
            return false;
        };
        if chat.exited {
            return false;
        }
        // Without the integration, Enter is the only sign of a command.
        let entered =
            !chat.integrated && !chat.touched && data.iter().any(|&c| c == b'\r' || c == b'\n');
        chat.record.at = now();
        let agent = chat.agent.as_mut();
        let changed = agent.is_some_and(|a| a.input(&data, Instant::now()));
        chat.pty.write(data);
        if entered {
            chat.touched = true;
            self.save(id);
        }
        entered || changed
    }
}

impl Hub {
    pub fn new(store: Store, scripts: PathBuf, socket: PathBuf) -> rusqlite::Result<Arc<Self>> {
        let mut state = State {
            main_folder: store.main_folder()?,
            pinned: store.pins()?,
            joined: store.joined()?,
            awake: Awake::new(
                store
                    .awake()?
                    .and_then(|name| Mode::named(&name))
                    .unwrap_or_default(),
            ),
            store,
            chats: BTreeMap::new(),
            clients: BTreeMap::new(),
            last_chat: 0,
            last_client: 0,
            home: os::home(),
            hostname: os::hostname(),
            socket,
            copies: scripts.with_file_name("copies"),
            talks: scripts.with_file_name("talks"),
            hub: Weak::new(),
            accounts: accounts::Accounts::new(scripts.with_file_name("accounts")),
            tools: calls::Desk::default(),
            control: control::Control::default(),
            scripts,
            events: Vec::new(),
            ending: BTreeMap::new(),
            stopping: false,
        };
        Ok(Arc::new_cyclic(|hub| {
            state.hub = hub.clone();
            Self {
                state: Mutex::new(state),
                pulls: pull::Looks::default(),
            }
        }))
    }

    /// Opens the chats of the previous run again: after a restart of the
    /// computer, or after `shutdown`. An agent that was running takes up its conversation.
    pub fn reopen(self: &Arc<Self>) {
        let mut state = self.lock();
        // Pipes of a core that was killed.
        let _ = std::fs::remove_dir_all(&state.talks);
        let left = state.store.left_open().unwrap_or_else(|e| {
            eprintln!("core: chats of the last run: {e}");
            Vec::new()
        });
        // Copies whose chats were closed while nothing had changed in them.
        let closed = state.store.history().unwrap_or_default();
        let keys = closed.into_iter().filter(|r| r.more.copy.is_some());
        let keys: Vec<String> = keys.map(|r| r.key).collect();
        let hub = self.clone();
        thread::spawn(move || keys.iter().for_each(|key| hub.look_at_copy(key)));
        for record in left {
            let key = record.key.clone();
            let first = accounts::resume(&record.more).filter(|_| record.more.live);
            let opened = existing(record.folder.clone())
                .and_then(|_| state.open_chat(self, record, true, (80, 24), first));
            // Its folder is gone.
            if opened.is_err() {
                complain(state.store.close_chat(&key, now()));
            }
        }
        // "Always" holds from the start, with nothing else going on.
        state.publish();
    }

    /// The computer could not be kept awake. See `awake.rs`.
    pub fn awake_failed(&self, choice: u64, problem: String) {
        let mut state = self.lock();
        if state.awake.failed(choice, problem) {
            state.awake_changed();
            state.publish();
        }
    }

    /// Where an agent that is about to start has to work: in the copy its chat
    /// has, or in a new one when another agent is in the same repository.
    fn place(&self, p: &Value) -> Result<Value, Error> {
        let (key, cwd) = (text(p, "key")?, text(p, "cwd")?);
        let cwd = PATHS
            .normalize(cwd)
            .ok_or_else(|| Error::invalid("cwd must be a full path"))?;
        let repository =
            copy::repository(&cwd).and_then(|(top, inside)| Some((PATHS.normalize(&top)?, inside)));
        let top = repository.as_ref().map_or(&cwd, |(top, _)| top);
        let mut state = self.lock();
        let chats = state.chats.iter_mut();
        let (&id, chat) = chats
            .into_iter()
            .find(|(_, c)| c.record.key == key)
            .ok_or_else(no_chat)?;
        if let Some((id, _)) = agent::known(text(p, "agent")?) {
            chat.agent.get_or_insert_with(|| Agent::new(id));
        }
        let has = chat.record.more.copy.clone();
        // A worker that is about to start stays with its copy, wherever its shell went.
        let task = chat.crew.has_task();
        let has =
            has.filter(|c| (task || PATHS.same(&c.folder, top)) && Path::new(&c.path).is_dir());
        let within = |copy: &Copy| {
            let inside = repository.iter().flat_map(|(_, inside)| inside.split('/'));
            let mut path = PathBuf::from(&copy.path);
            path.extend(inside.filter(|part| !part.is_empty()));
            // A folder that is not in the last commit.
            let path = if path.is_dir() {
                path
            } else {
                PathBuf::from(&copy.path)
            };
            json!({ "folder": path })
        };
        if let Some(copy) = has {
            return Ok(within(&copy));
        }
        let one_already = chat.record.more.copy.is_some();
        if let Some(agent) = &mut chat.agent {
            agent.at = Some(top.clone());
        }
        let taken = state.chats.iter().any(|(&other, c)| {
            // One in a copy is in nobody's way.
            other != id
                && !c.exited
                && c.agent.as_ref().is_some_and(|a| match &a.at {
                    Some(at) => PATHS.same(at, top),
                    None => c.record.more.copy.is_none() && PATHS.within(&c.record.folder, top),
                })
        });
        let old = p["old"].as_bool().unwrap_or(false);
        if repository.is_none() || !taken || old || one_already {
            return Ok(json!({}));
        }
        let parent = state.copies.join(state.store.uuid()?);
        state.publish();
        drop(state);
        let copy = copy::make(top, &parent).map_err(git_failed)?;
        let mut state = self.lock();
        let chat = state.chats.get_mut(&id).filter(|c| c.record.key == key);
        let Some(chat) = chat else {
            drop(state);
            copy::remove(&copy);
            return Err(no_chat());
        };
        if let Some(agent) = &mut chat.agent {
            agent.at = None;
        }
        chat.changed_files = 0;
        chat.record.more.copy = Some(copy.clone());
        state.save(id);
        state.publish();
        Ok(within(&copy))
    }

    /// Counts the changes in the copy of a chat, open or in the history. An
    /// unchanged copy that no agent works in is deleted.
    fn look_at_copy(&self, key: &str) {
        // A count takes a while. One that began while an agent was there may have
        // missed its last files, and says nothing about an unchanged copy.
        while self.count_copy(key) {}
    }

    /// `true` when that has to be done again before the copy can be deleted.
    fn count_copy(&self, key: &str) -> bool {
        let closed = |state: &State| state.store.history_item(key).ok().flatten();
        let (copy, worked) = {
            let state = self.lock();
            let open = state.chats.values().find(|c| c.record.key == key);
            let more = open.map(|c| c.record.more.clone());
            let more = more.or_else(|| closed(&state).map(|r| r.more));
            (more.and_then(|more| more.copy), state.works_in_copy(key))
        };
        let Some(copy) = copy else { return false };
        let count = if Path::new(&copy.path).is_dir() {
            copy::count(&copy)
        } else {
            Ok(0)
        };
        let count = match count {
            Ok(count) => count,
            Err(e) => {
                eprintln!("core: a separate copy: {e}");
                return false;
            }
        };
        let mut state = self.lock();
        let works = state.works_in_copy(key);
        if let Some((id, chat)) = state.with_copy(key, &copy) {
            chat.changed_files = count;
            if count > 0 || works || worked {
                state.publish();
                return count == 0 && !works;
            }
            chat.record.more.copy = None;
            state.save(id);
            state.publish();
        } else {
            let still = closed(&state).filter(|r| r.more.copy.as_ref() == Some(&copy));
            let Some(mut record) = still.filter(|_| count == 0 && !works) else {
                return false;
            };
            if worked {
                return true;
            }
            record.more.copy = None;
            complain(state.store.save_more(key, &record.more));
        }
        drop(state);
        copy::remove(&copy);
        false
    }

    /// Waits for the programs of a stopped or closed chat, and then looks at its copy.
    fn ended(&self, key: &str, programs: Option<JoinHandle<()>>) {
        if let Some(programs) = programs {
            let _ = programs.join();
        }
        let mut state = self.lock();
        if let Some(times) = state.ending.get_mut(key) {
            *times -= 1;
            if *times == 0 {
                state.ending.remove(key);
            }
        }
        drop(state);
        self.look_at_copy(key);
    }

    /// The copy of a chat whose agent is not in the middle of something.
    fn quiet_copy(&self, p: &Value) -> Result<(String, Copy), Error> {
        let mut state = self.lock();
        let chat = state.chat(chat_id(p)?)?;
        let copy = chat.record.more.copy.clone();
        match copy.filter(|_| !chat.agent_at_work()) {
            Some(copy) => Ok((chat.record.key.clone(), copy)),
            None => Err(Error::new("not_ready", "there is nothing to keep yet")),
        }
    }

    /// After Keep and Discard: an agent that is still there goes on in the
    /// copy, from `base`; otherwise the copy has done its work.
    fn settle_copy(&self, p: &Value, key: &str, copy: &Copy, base: String) -> Result<Value, Error> {
        let mut state = self.lock();
        let mut done = false;
        if let Some((id, chat)) = state.with_copy(key, copy) {
            chat.changed_files = 0;
            done = chat.agent.is_none();
            let next = Copy {
                base,
                ..copy.clone()
            };
            chat.record.more.copy = (!done).then_some(next);
            state.save(id);
        }
        state.publish();
        let info = state.info(chat_id(p)?);
        drop(state);
        if done {
            copy::remove(copy);
        }
        info
    }

    fn keep_copy(&self, p: &Value) -> Result<Value, Error> {
        let mark = !p["mark"].is_null() && flag(p, "mark")?;
        let (key, copy) = self.quiet_copy(p)?;
        match copy::keep(&copy, mark).map_err(git_failed)? {
            Kept::Done(base) => self.settle_copy(p, &key, &copy, base),
            Kept::Clashes(files) => Err(Error::new("conflict", files.join("\n"))),
        }
    }

    fn discard_copy(&self, p: &Value) -> Result<Value, Error> {
        let (key, copy) = self.quiet_copy(p)?;
        let agent_stays = self.lock().chat(chat_id(p)?)?.agent.is_some();
        if agent_stays {
            copy::reset(&copy).map_err(git_failed)?;
        }
        let base = copy.base.clone();
        self.settle_copy(p, &key, &copy, base)
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn add_client(&self, peer: Option<u32>, close: Box<dyn Fn() + Send + Sync>) -> Arc<Client> {
        let mut state = self.lock();
        state.last_client += 1;
        let id = state.last_client;
        let client = Arc::new(Client::new(id, peer, close));
        state.clients.insert(id, client.clone());
        client
    }

    pub fn remove_client(&self, id: u64) {
        let mut state = self.lock();
        state.clients.remove(&id);
        for chat in state.chats.values_mut() {
            chat.viewers.remove(&id);
        }
        state.tools_left(id);
        state.talks_left(id);
        state.publish();
    }

    /// Handles one JSON message. `false` means it was not a request.
    pub fn request(self: &Arc<Self>, client: &Client, message: &Value) -> bool {
        let (Some(id), Some(method)) = (message.get("id"), message["method"].as_str()) else {
            return false;
        };
        let params = &message["params"];
        let reply = |result: Result<Value, Error>| {
            client.push_control(answer(id, result));
        };
        let mut state = self.lock();
        if state.stopping {
            reply(Err(Error::new("busy", "the core is shutting down")));
        } else if method != "hello" && !client.greeted.load(Ordering::Relaxed) {
            reply(Err(Error::new("hello_required", "hello must come first")));
        } else if method == "chat.attach" {
            if let Err(e) = state.attach(self, client, id, params) {
                reply(Err(e));
            }
        } else if method == "tool.call" {
            // Answered later if the user or a window has to do something first.
            if let Err(e) = state.tool_call(client, id, params) {
                reply(Err(e));
            }
        } else if method == "core.shutdown" {
            match flag(params, "force") {
                Ok(false) if state.chats.values().any(Chat::agent_at_work) => {
                    reply(Err(Error::new("busy", "agents are working")));
                }
                Ok(_) => {
                    reply(Ok(json!({})));
                    self.shutdown(state, client);
                    return true;
                }
                Err(e) => reply(Err(e)),
            }
        } else if matches!(
            method,
            "agent.place"
                | "copy.keep"
                | "copy.discard"
                | "pull.get"
                | "pull.failures"
                | "files.list"
                | "files.read"
                | "files.where"
                | "files.write"
        ) {
            // These wait for Git, `gh` or the disk, and nobody else may wait for them.
            if let Some(client) = state.clients.get(&client.id).cloned() {
                let (hub, params) = (self.clone(), params.clone());
                let (id, method) = (id.clone(), method.to_owned());
                thread::spawn(move || {
                    let result = match method.as_str() {
                        "agent.place" => hub.place(&params),
                        "copy.keep" => hub.keep_copy(&params),
                        "pull.get" => hub.get_pull(&params),
                        "pull.failures" => hub.pull_failures(&params),
                        "copy.discard" => hub.discard_copy(&params),
                        _ => {
                            let folders = hub.lock().shown_folders();
                            files::call(&folders, &method, &params)
                        }
                    };
                    client.push_control(answer(&id, result));
                });
            }
        } else {
            reply(state.call(self, client, method, params));
            if method == "tools.offer" {
                self.look_at_desktop();
            }
        }
        state.publish();
        true
    }

    fn shutdown(&self, mut state: MutexGuard<'_, State>, asking: &Client) {
        state.stopping = true;
        let ids: Vec<u32> = state.chats.keys().copied().collect();
        let killed: Vec<JoinHandle<()>> = ids
            .into_iter()
            .filter_map(|id| state.put_down(id))
            .collect();
        state.publish();
        // A named pipe has no file.
        #[cfg(unix)]
        let socket = state.socket.clone();
        drop(state);
        asking.flush(Duration::from_secs(1));
        for thread in killed {
            let _ = thread.join();
        }
        #[cfg(unix)]
        let _ = std::fs::remove_file(socket);
        std::process::exit(0);
    }

    pub fn input(&self, id: u32, data: Vec<u8>) {
        let mut state = self.lock();
        // Keys in the terminal behind a talk could only disturb it.
        let talks = state.chats.get(&id).is_some_and(|c| c.talk.is_some());
        if !talks && state.typed(id, data) {
            state.publish();
        }
    }

    /// Takes output of a shell. `None` once the chat is gone; otherwise
    /// whether the shell's folder has to be looked up.
    pub fn output(self: &Arc<Self>, id: u32, data: &[u8]) -> Option<Option<Duration>> {
        let mut state = self.lock();
        let chat = state.chats.get_mut(&id)?;
        let mut reports = Vec::new();
        let agent = &mut chat.agent;
        let mut changed = agent.as_mut().is_some_and(|a| a.output(Instant::now()));
        let more = &mut chat.record.more;
        // It works: the chat stays with this folder.
        let settles = changed && more.home.is_none();
        if settles {
            more.home = Some(chat.record.folder.clone());
        }
        chat.scanner.feed(data, |osc| {
            reports.extend(report(osc, &chat.nonce));
            changed |= agent.as_mut().is_some_and(|a| a.notified(osc));
        });
        chat.replay.push(data);
        if !chat.viewers.is_empty() {
            chat.viewed = true;
            let frame = Arc::new(output_frame(id, data));
            let viewers: Vec<u64> = chat.viewers.iter().copied().collect();
            for viewer in viewers {
                if let Some(client) = state.clients.get(&viewer) {
                    client.push_output(Stream::Terminal(id), frame.clone());
                }
            }
        }
        if settles {
            state.save(id);
        }
        if changed || !reports.is_empty() {
            for r in reports {
                state.shell_report(self, id, r);
            }
            state.publish();
        }
        let chat = state.chats.get(&id)?;
        Some(if chat.folder_unsaid() && !chat.exited {
            Some(Duration::from_millis(150))
        } else {
            chat.agent.as_ref().and_then(Agent::silence)
        })
    }

    /// The shell printed nothing for as long as `output` asked for.
    pub fn silent(self: &Arc<Self>, id: u32) {
        let mut state = self.lock();
        let Ok(chat) = state.chat(id) else { return };
        if chat.agent.as_mut().is_some_and(|a| a.tick(Instant::now())) {
            state.recount(self, id);
            state.publish();
            return;
        }
        if !chat.folder_unsaid() || chat.exited {
            return;
        }
        if let Some(cwd) = chat.pty.pid.and_then(os::process_cwd) {
            // A lookup names the target of a link: keep the name already known.
            let known = std::fs::canonicalize(&chat.record.folder);
            if known.is_ok_and(|real| real.as_os_str() == cwd.as_str()) {
                return;
            }
            state.set_cwd(id, &cwd);
            state.publish();
        }
    }

    /// The open chats, for the look at what they use.
    #[cfg(target_os = "linux")]
    pub fn roots(&self) -> Vec<crate::load::Root> {
        let state = self.lock();
        let chats = state.chats.values();
        chats
            .map(|c| (c.record.key.clone(), c.pty.pid.filter(|_| !c.exited)))
            .collect()
    }

    /// Takes the load of every heavy chat, by key. The others have none.
    #[cfg(target_os = "linux")]
    pub fn set_loads(&self, loads: &HashMap<String, u8>) {
        let mut state = self.lock();
        for chat in state.chats.values_mut() {
            chat.load = loads.get(&chat.record.key).copied();
        }
        state.publish();
    }

    pub fn exited(&self, id: u32, signalled: bool, code: u32) {
        let mut state = self.lock();
        let Ok(chat) = state.chat(id) else { return };
        // Stopped by the app: what becomes of the chat is decided there.
        if std::mem::replace(&mut chat.exited, true) {
            return;
        }
        state.talk_lost(id);
        let Ok(chat) = state.chat(id) else { return };
        if rules::on_exit(signalled, code, chat.touched) == rules::ExitAction::Close {
            state.retire(id);
        }
        state.publish();
    }

    pub fn resync(&self, client: &Client, streams: &[Stream]) {
        let mut state = self.lock();
        for &stream in streams {
            let frame = match stream {
                Stream::Terminal(id) => state.chats.get_mut(&id).and_then(|chat| {
                    let there = chat.viewers.contains(&client.id);
                    there.then(|| chat.replay_frame(id))
                }),
                Stream::Talk(id) if state.sees_talk(client.id, id) => {
                    // The others get what is new; here the whole replaces it.
                    state.tell_windows(id);
                    state.talk_reset(id)
                }
                Stream::Talk(_) => None,
            };
            match frame {
                Some(frame) => client.push_replay(stream, frame),
                None => client.discard(stream),
            }
        }
    }
}

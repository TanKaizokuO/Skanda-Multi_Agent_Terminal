//! The one place that holds state: chats, folders, connected windows.

use crate::client::Client;
use crate::proto::{Error, event, json_frame, output_frame};
use crate::rules::PATHS;
use crate::shell::Pty;
use crate::store::{Record, Store};
use crate::term::{Replay, Report, Scanner, report};
use crate::{os, rules};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const PROTOCOL: u64 = 1;
/// A command longer than this is stored cut short.
const COMMAND_LIMIT: usize = 8 << 10;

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
    agent: Option<String>,
    status: &'static str,
    untouched: bool,
    copy: Option<()>,
    created_at: i64,
    last_used_at: i64,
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
            agent: None,
            status: if self.exited { "exited" } else { "shell" },
            untouched: !self.touched,
            copy: None,
            created_at: self.record.created_at,
            last_used_at: self.record.at,
        }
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
    home: String,
    hostname: String,
    scripts: PathBuf,
    #[cfg(unix)]
    socket: PathBuf,
    /// Events waiting until the response to the current request is queued.
    events: Vec<Value>,
    stopping: bool,
}

pub struct Hub {
    state: Mutex<State>,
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

fn no_chat() -> Error {
    Error::new("not_found", "no such chat")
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
            "mainFolder": self.main_folder, "pinned": self.pinned,
            "chats": chats, "home": self.home,
        })
    }

    fn relist(&mut self) {
        let open: Vec<String> = self
            .chats
            .values()
            .map(|c| c.record.folder.clone())
            .collect();
        let open: Vec<&str> = open.iter().map(String::as_str).collect();
        for chat in self.chats.values_mut() {
            let main = self.main_folder.as_deref();
            chat.listed = PATHS.listing(&chat.record.folder, main, &self.pinned, &open);
        }
    }

    fn broadcast(&self, value: &Value) {
        let frame = json_frame(value);
        for client in self.clients.values() {
            if client.greeted.load(Ordering::Relaxed) {
                client.push_control(frame.clone());
            }
        }
    }

    /// Sends waiting events, then every chat that changed. A new time of last
    /// use alone is not a change worth sending.
    fn publish(&mut self) {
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
    }

    fn save(&mut self, id: u32) {
        if let Some(chat) = self.chats.get(&id) {
            complain(self.store.save_chat(&chat.record, chat.touched));
        }
    }

    fn open_chat(
        &mut self,
        hub: &Arc<Hub>,
        record: Record,
        touched: bool,
        size: (u16, u16),
    ) -> Result<u32, Error> {
        let id = self
            .last_chat
            .checked_add(1)
            .ok_or_else(|| Error::new("internal", "out of ids"))?;
        let nonce = self.store.uuid()?;
        let pty = Pty::spawn(hub, id, &self.scripts, &record.folder, size, &nonce)?;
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
            nonce,
            size,
            pty,
            scanner: Scanner::default(),
            replay: Replay::default(),
            viewers: BTreeSet::new(),
            sent: None,
        };
        self.chats.insert(id, chat);
        self.relist();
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
        };
        let id = self.open_chat(hub, record, false, size)?;
        self.info(id)
    }

    /// Takes a chat off the list: into the history if it was touched.
    fn retire(&mut self, id: u32) -> Option<JoinHandle<()>> {
        self.save(id);
        let chat = self.chats.remove(&id)?;
        complain(self.store.close_chat(&chat.record.key, now()));
        self.clients.values().for_each(|c| c.discard(id));
        self.events
            .push(event("chat.removed", json!({ "chat": id })));
        if chat.touched {
            self.events.push(event("history.changed", json!({})));
        }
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

    fn shell_report(&mut self, id: u32, report: Report) {
        let hostname = self.hostname.clone();
        let Ok(chat) = self.chat(id) else { return };
        match report {
            Report::Prompt { cwd } => {
                chat.integrated = true;
                chat.running = false;
                self.set_cwd(id, &cwd);
            }
            Report::Command(mut command) => {
                chat.touched = true;
                chat.running = true;
                chat.record.at = now();
                if rules::stores_command(&command) {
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
        client.push_replay(id, frame);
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

    /// Every request except `chat.attach` and `core.shutdown`.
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
            "chat.detach" => {
                let id = chat_id(p)?;
                self.chat(id)?.viewers.remove(&client.id);
                client.discard(id);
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
                let title = text(p, "title")?.trim();
                if title.is_empty()
                    || title.chars().count() > 200
                    || title.contains(char::is_control)
                {
                    return Err(Error::invalid(
                        "title must be 1 to 200 printable characters",
                    ));
                }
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
                    self.chat(id)?.order = place;
                }
                Ok(json!({}))
            }
            "chat.close" => {
                let id = chat_id(p)?;
                let force = !p["force"].is_null() && flag(p, "force")?;
                if self.chat(id)?.busy() && !force {
                    return Err(Error::new("busy", "something is still running"));
                }
                self.retire(id);
                Ok(json!({}))
            }
            "folder.pin" | "folder.unpin" | "folder.reorder" => self.pin(method, p),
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
                let id = self.open_chat(hub, record, true, size)?;
                self.store.remove_history(key)?;
                self.events.push(event("history.changed", json!({})));
                self.info(id)
            }
            "copy.keep" | "copy.discard" => {
                self.chat(chat_id(p)?)?;
                Err(Error::new("not_ready", "separate copies are not built yet"))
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

    fn history(&mut self, p: &Value) -> Result<Value, Error> {
        let scope = path(p, "folder")?;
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
                let listed =
                    |query| PATHS.in_history(&r.folder, &r.title, &scope, query, &self.home);
                if listed(query) {
                    return Some((r, None));
                }
                // Not by its name or folder; perhaps by what was run in it.
                let command = commands.get(&r.key).filter(|_| listed(""))?.clone();
                Some((r, Some(command)))
            })
            .take(limit as usize)
            .map(|(r, command)| {
                json!({ "command": command, "key": r.key, "title": r.title, "folder": r.folder,
                        "agent": null, "closedAt": r.at, "outside": false })
            })
            .collect();
        Ok(Value::Array(items))
    }
}

impl Hub {
    pub fn new(mut store: Store, scripts: PathBuf, socket: PathBuf) -> rusqlite::Result<Arc<Self>> {
        // Removed at shutdown; a named pipe goes away by itself.
        #[cfg(windows)]
        let _ = socket;
        store.close_all(now())?;
        let state = State {
            main_folder: store.main_folder()?,
            pinned: store.pins()?,
            store,
            chats: BTreeMap::new(),
            clients: BTreeMap::new(),
            last_chat: 0,
            last_client: 0,
            home: os::home(),
            hostname: os::hostname(),
            scripts,
            #[cfg(unix)]
            socket,
            events: Vec::new(),
            stopping: false,
        };
        Ok(Arc::new(Self {
            state: Mutex::new(state),
        }))
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn add_client(&self, close: Box<dyn Fn() + Send + Sync>) -> Arc<Client> {
        let mut state = self.lock();
        state.last_client += 1;
        let id = state.last_client;
        let client = Arc::new(Client::new(id, close));
        state.clients.insert(id, client.clone());
        client
    }

    pub fn remove_client(&self, id: u64) {
        let mut state = self.lock();
        state.clients.remove(&id);
        for chat in state.chats.values_mut() {
            chat.viewers.remove(&id);
        }
    }

    /// Handles one JSON message. `false` means it was not a request.
    pub fn request(self: &Arc<Self>, client: &Client, message: &Value) -> bool {
        let (Some(id), Some(method)) = (message.get("id"), message["method"].as_str()) else {
            return false;
        };
        let params = &message["params"];
        let reply = |result: Result<Value, Error>| {
            let body = match result {
                Ok(result) => json!({ "id": id, "result": result }),
                Err(e) => json!({ "id": id, "error": { "code": e.code, "message": e.message } }),
            };
            client.push_control(json_frame(&body));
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
        } else if method == "core.shutdown" {
            // No agents yet, so there is nothing to be busy with.
            match flag(params, "force") {
                Ok(_) => {
                    reply(Ok(json!({})));
                    self.shutdown(state, client);
                }
                Err(e) => reply(Err(e)),
            }
            return true;
        } else {
            reply(state.call(self, client, method, params));
        }
        state.publish();
        true
    }

    fn shutdown(&self, mut state: MutexGuard<'_, State>, asking: &Client) {
        state.stopping = true;
        let ids: Vec<u32> = state.chats.keys().copied().collect();
        let killed: Vec<JoinHandle<()>> =
            ids.into_iter().filter_map(|id| state.retire(id)).collect();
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
        let Ok(chat) = state.chat(id) else { return };
        if chat.exited {
            return;
        }
        // Without the integration, Enter is the only sign of a command.
        let entered =
            !chat.integrated && !chat.touched && data.iter().any(|&c| c == b'\r' || c == b'\n');
        chat.record.at = now();
        chat.pty.write(data);
        if entered {
            chat.touched = true;
            state.save(id);
            state.publish();
        }
    }

    /// Takes output of a shell. `None` once the chat is gone; otherwise
    /// whether the shell's folder has to be looked up.
    pub fn output(&self, id: u32, data: &[u8]) -> Option<bool> {
        let mut state = self.lock();
        let chat = state.chats.get_mut(&id)?;
        let mut reports = Vec::new();
        chat.scanner
            .feed(data, |osc| reports.extend(report(osc, &chat.nonce)));
        chat.replay.push(data);
        if !chat.viewers.is_empty() {
            chat.viewed = true;
            let frame = Arc::new(output_frame(id, data));
            let viewers: Vec<u64> = chat.viewers.iter().copied().collect();
            for viewer in viewers {
                if let Some(client) = state.clients.get(&viewer) {
                    client.push_output(id, frame.clone());
                }
            }
        }
        if !reports.is_empty() {
            for r in reports {
                state.shell_report(id, r);
            }
            state.publish();
        }
        state.chats.get(&id).map(|c| c.folder_unsaid() && !c.exited)
    }

    pub fn check_cwd(&self, id: u32) {
        let mut state = self.lock();
        let Ok(chat) = state.chat(id) else { return };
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

    pub fn exited(&self, id: u32, signalled: bool, code: u32) {
        let mut state = self.lock();
        let Ok(chat) = state.chat(id) else { return };
        chat.exited = true;
        if rules::on_exit(signalled, code, chat.touched) == rules::ExitAction::Close {
            state.retire(id);
        }
        state.publish();
    }

    pub fn resync(&self, client: &Client, chats: &[u32]) {
        let mut state = self.lock();
        for &id in chats {
            match state.chats.get_mut(&id) {
                Some(chat) if chat.viewers.contains(&client.id) => {
                    let frame = chat.replay_frame(id);
                    client.push_replay(id, frame);
                }
                _ => client.discard(id),
            }
        }
    }
}

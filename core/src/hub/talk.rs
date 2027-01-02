//! Chats shown as a talk: Claude Code runs in the shell of the chat as ever,
//! but with two named pipes in place of the terminal. So the user's own
//! program, folder, account, separate copy and hooks apply, and the line that
//! is typed holds nothing the user has written: that goes through a pipe.

use super::{Chat, Client, Error, Hub, State, chat_id, flag, no_chat, now, text};
use crate::agent::{self, Agent, Status};
use crate::client::Stream;
use crate::proto::{event, json_frame};
use crate::talk::{self, Book, Change, Line, Lines, No, Turn};
use crate::{os, shell};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, SyncSender, channel, sync_channel};
use std::thread;
use std::time::Duration;

/// Longest that new text waits to be passed on in one piece.
const CALM: Duration = Duration::from_millis(50);
/// Until the prompt stands, as for a line that is typed there.
const PROMPT: Duration = Duration::from_millis(150);
/// The last words of an agent that has ended may still be in the pipe.
const LAST_WORDS: Duration = Duration::from_secs(1);
/// One that was asked to end gets this long, is then hung up, and after the
/// second time killed.
const PATIENCE: [Duration; 2] = [Duration::from_secs(3), Duration::from_secs(7)];
/// The longest message, in bytes.
const MESSAGE_LIMIT: usize = 256 << 10;
/// Lines that wait for the agent to read them.
const WAITING: usize = 128;
/// How much of a kept conversation is read, from its end.
const RECALL: u64 = 16 << 20;

/// The running agent of a talk.
struct Run {
    /// Tells it from one that ran before.
    tag: String,
    /// Gone once the agent is to end: that closes its input.
    input: Option<SyncSender<Value>>,
    /// Ends when everything it wrote has been read.
    over: Option<Receiver<()>>,
    /// It has written something.
    heard: bool,
    pipes: [PathBuf; 2],
}

impl Drop for Run {
    fn drop(&mut self) {
        for pipe in &self.pipes {
            // A thread may still wait for the other end, which will not come.
            // Held until the name is gone, so that none begins to wait.
            let _held = os::open_pipe(pipe);
            let _ = std::fs::remove_file(pipe);
        }
    }
}

pub(super) struct Talk {
    book: Book,
    state: &'static str,
    why: Option<&'static str>,
    run: Option<Run>,
    /// What the agent does apart from what it asks.
    rest: Status,
    viewers: BTreeSet<u64>,
    /// New text will be passed on in a moment.
    planned: bool,
    stops: u64,
}

const STARTING: &str = "starting";
const OPEN: &str = "open";
const ENDED: &str = "ended";

impl Talk {
    pub(super) fn starting() -> Self {
        Self {
            book: Book::default(),
            state: STARTING,
            why: None,
            run: None,
            rest: Status::Idle,
            viewers: BTreeSet::new(),
            planned: false,
            stops: 0,
        }
    }

    fn end(&mut self, why: &'static str) {
        self.run = None;
        self.book.over();
        (self.state, self.why) = (ENDED, Some(why));
    }

    /// Queues lines for the agent, or none of them.
    fn tell(&self, line: Value) -> Result<(), Error> {
        let input = self.run.as_ref().and_then(|r| r.input.as_ref());
        let sent = input.is_some_and(|input| input.try_send(line).is_ok());
        sent.then_some(())
            .ok_or_else(|| Error::new("busy", "Claude Code takes nothing at the moment"))
    }

    pub(super) fn asks(&self) -> bool {
        self.book.asks()
    }

    fn view(&self) -> Value {
        let (items, more) = self.book.part(None);
        json!({ "state": self.state, "why": self.why, "items": items, "more": more,
                "shortened": self.book.shortened })
    }
}

fn no_talk() -> Error {
    Error::new("no_talk", "this chat is not shown as a talk")
}

/// Reads the end of a conversation as Claude Code keeps it. Only ever reads.
fn recalled(file: &str) -> io::Result<Book> {
    let mut book = Book::default();
    if !Path::new(file).is_absolute() || !std::fs::metadata(file)?.is_file() {
        return Ok(book);
    }
    let mut file = File::open(file)?;
    let from = file.metadata()?.len().saturating_sub(RECALL);
    file.seek(SeekFrom::Start(from))?;
    let (mut lines, mut buf) = (Lines::default(), vec![0; 64 << 10]);
    // No further than it was long, should something still write to it.
    let mut file = file.take(RECALL);
    loop {
        let read = file.read(&mut buf)?;
        if read == 0 {
            break;
        }
        for line in lines.take(&buf[..read]) {
            if let Line::Said(kept) = line {
                book.recall(&kept);
            }
        }
    }
    book.over();
    book.shortened |= from > 0;
    Ok(book)
}

/// Makes the pipes and gives them with the end of the line that uses them.
fn pipes(folder: &Path, tag: &str) -> io::Result<([PathBuf; 2], String)> {
    os::private_dir(folder, true)?;
    let pipes = ["in", "out"].map(|end| folder.join(format!("{tag}.{end}")));
    let quoted = |path: &PathBuf| path.to_str().and_then(agent::quoted);
    let (Some(from), Some(to)) = (quoted(&pipes[0]), quoted(&pipes[1])) else {
        return Err(io::ErrorKind::InvalidInput.into());
    };
    os::named_pipe(&pipes[0])?;
    if let Err(e) = os::named_pipe(&pipes[1]) {
        let _ = std::fs::remove_file(&pipes[0]);
        return Err(e);
    }
    Ok((pipes, format!("<{from} >{to}")))
}

impl Chat {
    /// Takes what a line meant for the turn. `true` when the status has changed.
    fn turned(&mut self, turn: Option<Turn>, asked: bool) -> bool {
        let (Some(talk), Some(agent)) = (&mut self.talk, &mut self.agent) else {
            return false;
        };
        let asks = talk.book.asks();
        if let Some(turn) = turn {
            talk.rest = match turn {
                Turn::Works => Status::Working,
                Turn::Done => Status::Finished,
                Turn::Failed => Status::NeedsYou,
                Turn::Stopped => Status::Idle,
            };
        } else if asks == asked {
            return false;
        }
        let next = if asks { Status::NeedsYou } else { talk.rest };
        std::mem::replace(&mut agent.status, next) != next
    }
}

impl State {
    /// `chat.setView`: ends Claude Code and goes on with the same conversation
    /// in the other view. For a talk that has ended, `talk` goes on with it.
    pub(super) fn set_view(&mut self, p: &Value) -> Result<Value, Error> {
        let id = chat_id(p)?;
        let to_talk = match text(p, "view")? {
            "talk" => true,
            "terminal" => false,
            _ => return Err(Error::invalid("view must be terminal or talk")),
        };
        let refused = |why: &str| Err(Error::new("refused", why));
        let chat = self.chat(id)?;
        let more = &chat.record.more;
        let state = chat.talk.as_ref().map(|t| t.state);
        if to_talk == more.talk && !(to_talk && state == Some(ENDED)) {
            return self.info(id);
        }
        if chat.exited {
            return Err(Error::new("no_agent", "this chat has ended"));
        }
        if to_talk && !shell::takes_pipes() {
            return refused("a talk needs bash, Zsh or fish, and does not work on Windows yet");
        }
        if more.orchestrator || more.parent.is_some() {
            return refused("the Orchestrator and its workers stay in the terminal");
        }
        if !chat.integrated {
            return refused("the shell of this chat does not say when it is ready");
        }
        if chat.changes_view() {
            return Err(Error::new("busy", "this chat is about to go on"));
        }
        let asks = chat.talk.as_ref().is_some_and(|t| t.book.asks());
        match &chat.agent {
            Some(a) if a.id != "claude" => {
                return Err(Error::new("no_agent", "only Claude Code has a talk"));
            }
            Some(a) if a.status == Status::Working => {
                return Err(Error::new("busy", "Claude Code is working"));
            }
            // After an error or a limit it waits for the user, but asks nothing.
            Some(a)
                if chat.asks
                    || asks
                    || (a.status == Status::NeedsYou && state.is_none() && !chat.limited) =>
            {
                return Err(Error::new("asks", "Claude Code is asking something"));
            }
            Some(a) if a.draft > 0 => {
                return Err(Error::new("draft", "a message was typed and not sent"));
            }
            None if chat.busy() => {
                return Err(Error::new("busy", "something is still running"));
            }
            _ => {}
        }
        // One without a word in it is not the conversation that is known here.
        let line = super::accounts::resume(more).filter(|_| chat.agent.is_none() || more.live);
        let line = line.ok_or_else(|| {
            Error::new("no_conversation", "there is no conversation to go on with")
        })?;
        let was_talk = more.talk;
        (chat.record.more.talk, chat.record.more.live) = (to_talk, true);
        if to_talk {
            let talk = chat.talk.get_or_insert_with(Talk::starting);
            (talk.state, talk.why) = (STARTING, None);
        }
        if chat.agent.is_none() {
            self.go_on(id, line);
        } else {
            // At the prompt, when the old one has gone. Until then `first` also
            // says that the separate copy is still needed.
            chat.first = Some(line);
            let run = chat.talk.as_mut().and_then(|t| t.run.as_mut());
            match run.filter(|_| was_talk) {
                Some(run) => run.input = None,
                None => {
                    chat.pty.end_front(false);
                }
            }
            self.press(id);
        }
        self.save(id);
        self.talk_state(id);
        self.info(id)
    }

    /// Sees to it that an agent that was asked to end does.
    fn press(&self, id: u32) {
        let Some(hub) = self.hub.upgrade() else {
            return;
        };
        thread::spawn(move || {
            for (wait, force) in PATIENCE.into_iter().zip([false, true]) {
                thread::sleep(wait);
                let state = hub.lock();
                match state.chats.get(&id) {
                    Some(chat) if chat.first.is_some() => chat.pty.end_front(force),
                    _ => return,
                };
            }
        });
    }

    /// Types the line that brings a conversation back, or starts the talk with it.
    pub(super) fn go_on(&mut self, id: u32, line: String) {
        let Some(hub) = self.hub.upgrade() else {
            return;
        };
        let Ok(chat) = self.chat(id) else { return };
        if chat.record.more.talk {
            let talk = chat.talk.get_or_insert_with(Talk::starting);
            (talk.state, talk.why) = (STARTING, None);
            thread::spawn(move || hub.start_talk(id, &line));
            self.talk_state(id);
        } else {
            chat.talk = None;
            self.typed(id, format!("{line}\r").into_bytes());
        }
    }

    /// The prompt is back in a chat with a talk. `ran` is whether a command had
    /// been running, and `first` what goes on there now.
    pub(super) fn talk_prompt(&mut self, id: u32, first: Option<String>, ran: bool) {
        let Some(hub) = self.hub.upgrade() else {
            return;
        };
        let Some(talk) = self.chats.get_mut(&id).and_then(|c| c.talk.as_mut()) else {
            return;
        };
        let run = talk.run.as_mut().filter(|_| ran || first.is_some());
        let over = run.and_then(|r| r.over.take());
        if over.is_none() && first.is_none() {
            return;
        }
        if first.is_some() {
            talk.state = STARTING;
        }
        thread::spawn(move || {
            thread::sleep(PROMPT);
            if let Some(over) = over {
                let _ = over.recv_timeout(LAST_WORDS);
            }
            let mut state = hub.lock();
            let chat = state.chats.get_mut(&id).filter(|c| !c.exited);
            let Some(talk) = chat.and_then(|c| c.talk.as_mut()) else {
                return;
            };
            let heard = talk.run.take().is_some_and(|run| run.heard);
            let worked = talk.rest == Status::Working || talk.book.asks();
            talk.book.over();
            talk.rest = Status::Idle;
            if let Some(line) = first {
                state.tell_windows(id);
                state.go_on(id, line);
            } else {
                talk.end(if !heard {
                    "Claude Code could not start. The terminal of this chat says more."
                } else if worked {
                    "Claude Code ended in the middle of its work."
                } else {
                    "Claude Code has ended."
                });
                state.tell_windows(id);
                state.talk_state(id);
            }
            state.publish();
        });
    }

    /// The shell of a chat has gone, and its agent with it.
    pub(super) fn talk_lost(&mut self, id: u32) {
        if let Some(talk) = self.chats.get_mut(&id).and_then(|c| c.talk.as_mut()) {
            talk.end("The shell of this chat has ended.");
            self.tell_windows(id);
            self.talk_state(id);
        }
    }

    /// Sends a frame to the windows that show this talk.
    fn to_viewers(&self, id: u32, value: &Value) {
        let Some(talk) = self.chats.get(&id).and_then(|c| c.talk.as_ref()) else {
            return;
        };
        if talk.viewers.is_empty() {
            return;
        }
        let frame = Arc::new(json_frame(value));
        let viewers = talk.viewers.iter().filter_map(|v| self.clients.get(v));
        viewers.for_each(|client| client.push_output(Stream::Talk(id), frame.clone()));
    }

    fn talk_state(&self, id: u32) {
        if let Some(talk) = self.chats.get(&id).and_then(|c| c.talk.as_ref()) {
            let data = json!({ "chat": id, "state": talk.state, "why": talk.why });
            self.to_viewers(id, &event("talk.state", data));
        }
    }

    /// Tells the windows what is new in a talk.
    pub(super) fn tell_windows(&mut self, id: u32) {
        let Some(talk) = self.chats.get_mut(&id).and_then(|c| c.talk.as_mut()) else {
            return;
        };
        let news = talk.book.news();
        if talk.viewers.is_empty() {
            return;
        }
        for change in news {
            let value = match change {
                Change::Item(item) => event("talk.item", json!({ "chat": id, "item": item })),
                Change::More(n, text) => {
                    event("talk.text", json!({ "chat": id, "n": n, "text": text }))
                }
            };
            self.to_viewers(id, &value);
        }
    }

    /// The whole talk anew, as the answer to `talk.attach` has it.
    pub(super) fn talk_reset(&mut self, id: u32) -> Option<Vec<u8>> {
        let talk = self.chats.get_mut(&id)?.talk.as_mut()?;
        let mut data = talk.view();
        data["chat"] = id.into();
        Some(json_frame(&event("talk.reset", data)))
    }

    fn reset_windows(&mut self, id: u32) {
        let Some(frame) = self.talk_reset(id) else {
            return;
        };
        let Some(talk) = self.chats.get_mut(&id).and_then(|c| c.talk.as_mut()) else {
            return;
        };
        // All of it is in there.
        talk.book.news();
        let viewers = talk.viewers.iter().filter_map(|v| self.clients.get(v));
        viewers.for_each(|client| client.push_replay(Stream::Talk(id), frame.clone()));
    }

    /// Sends a message of the user.
    pub(super) fn say(&mut self, id: u32, words: &str) -> Result<(), Error> {
        if words.trim().is_empty() || words.len() > MESSAGE_LIMIT {
            return Err(Error::invalid("text must be 1 byte to 256 KiB"));
        }
        let chat = self.chat(id)?;
        let talk = chat.talk.as_mut().ok_or_else(no_talk)?;
        match talk.state {
            ENDED => return Err(Error::new("ended", "this talk has ended")),
            STARTING => return Err(Error::new("busy", "this talk is about to start")),
            _ => {}
        }
        talk.tell(talk::message(words))?;
        talk.book.sent(words);
        chat.record.at = now();
        let asks = chat.talk.as_ref().is_some_and(|t| t.book.asks());
        chat.turned(Some(Turn::Works), asks);
        self.tell_windows(id);
        self.save(id);
        Ok(())
    }

    pub(super) fn talk_call(
        &mut self,
        client: &Client,
        method: &str,
        p: &Value,
    ) -> Result<Value, Error> {
        let id = chat_id(p)?;
        if method == "talk.send" {
            self.say(id, text(p, "text")?)?;
            return Ok(json!({}));
        }
        // What was written before this request goes out before its answer.
        self.tell_windows(id);
        let chat = self.chat(id)?;
        let talk = chat.talk.as_mut().ok_or_else(no_talk)?;
        match method {
            "talk.attach" => {
                client.discard(Stream::Talk(id));
                talk.viewers.insert(client.id);
                return Ok(talk.view());
            }
            "talk.detach" => {
                talk.viewers.remove(&client.id);
                client.discard(Stream::Talk(id));
                return Ok(json!({}));
            }
            "talk.older" => {
                let before = p["before"].as_u64();
                let before =
                    before.ok_or_else(|| Error::invalid("before must be the n of an item"))?;
                let (items, more) = talk.book.part(Some(before));
                return Ok(
                    json!({ "items": items, "more": more, "shortened": talk.book.shortened }),
                );
            }
            _ => {}
        }
        if talk.state != OPEN {
            return Err(Error::new("ended", "this talk is not running"));
        }
        let asked = talk.book.asks();
        if method == "talk.interrupt" {
            if talk.rest != Status::Working && !asked {
                return Err(Error::new("idle", "Claude Code is not working"));
            }
            talk.stops += 1;
            // The first line is the one that stops it. Without room for that
            // nothing changes; a refusal that is lost is for a stopped turn.
            let stop = format!("skanda-stop-{}", talk.stops);
            talk.tell(talk::control(&stop, "interrupt"))?;
            for line in talk.book.stop(&stop).into_iter().skip(1) {
                let _ = talk.tell(line);
            }
        } else {
            let allow = flag(p, "allow")?;
            let words = match &p["words"] {
                Value::Null => None,
                _ => Some(text(p, "words")?),
            };
            let answers = match &p["answers"] {
                Value::Null => None,
                Value::Object(answers) => Some(answers),
                _ => return Err(Error::invalid("answers must be an object")),
            };
            if p.to_string().len() > MESSAGE_LIMIT {
                return Err(Error::invalid("the answer is too long"));
            }
            let request = text(p, "request")?;
            let line = talk.book.answer(request, allow, words, answers);
            let line = line.map_err(|no| match no {
                No::Unknown => Error::new("not_found", "no such request"),
                No::Answered => Error::new("answered", "this request has been answered"),
                No::Invalid(why) => Error::invalid(why),
            })?;
            if talk.tell(line).is_err() {
                // It can never be answered now, and waits for nobody else.
                talk.end("Claude Code did not take an answer.");
                chat.pty.end_front(false);
                self.talk_state(id);
                return Err(Error::new("ended", "Claude Code did not take the answer"));
            }
        }
        chat.turned(None, asked);
        self.tell_windows(id);
        Ok(json!({}))
    }
}

impl Chat {
    /// An agent is about to end or to start, for the other view or the same one.
    pub(super) fn changes_view(&self) -> bool {
        let talk = self.talk.as_ref();
        self.first.is_some() || talk.is_some_and(|t| t.state == STARTING || !self.record.more.talk)
    }
}

impl Hub {
    /// Starts Claude Code at the prompt of a chat, with pipes. Waits for the
    /// disk, so it has a thread of its own.
    fn start_talk(self: &Arc<Self>, id: u32, line: &str) {
        self.recall(id);
        let (folder, tag) = {
            let state = self.lock();
            (state.talks.clone(), state.store.uuid())
        };
        let made = tag.map_err(io::Error::other);
        let made = made.and_then(|tag| Ok((pipes(&folder, &tag)?, tag)));
        let mut state = self.lock();
        let chat = state.chats.get_mut(&id).filter(|c| !c.exited);
        let Some(chat) = chat else {
            if let Ok(((pipes, _), _)) = made {
                pipes.iter().for_each(|p| drop(std::fs::remove_file(p)));
            }
            return;
        };
        let talk = chat.talk.get_or_insert_with(Talk::starting);
        match made {
            Ok(((pipes, ends), tag)) => {
                let (input, lines) = sync_channel(WAITING);
                let (over, ended) = channel();
                // What the SDK of Claude Code says first as well.
                let _ = input.try_send(talk::control("skanda-start", "initialize"));
                let (from, to) = (pipes[1].clone(), pipes[0].clone());
                thread::spawn(move || write_lines(&to, &lines));
                let (hub, name) = (self.clone(), tag.clone());
                thread::spawn(move || hub.read_talk(id, &name, &from, over));
                talk.run = Some(Run {
                    tag,
                    input: Some(input),
                    over: Some(ended),
                    heard: false,
                    pipes,
                });
                talk.rest = Status::Idle;
                // It is followed by what it writes, not by the terminal.
                let mut agent = Agent::new("claude");
                agent.reports = true;
                chat.agent = Some(agent);
                // The space keeps it out of the shell's history, where that is set.
                let line = format!(" {line} {} {ends}\r", talk::FLAGS);
                chat.pty.write(line.into_bytes());
            }
            Err(e) => {
                eprintln!("core: the pipes of a talk: {e}");
                talk.end("Skanda could not connect to Claude Code.");
                chat.record.more.live = false;
                state.save(id);
                state.talk_state(id);
            }
        }
        state.publish();
    }

    /// Reads what was said before, when the talk has nothing yet.
    pub(super) fn recall(&self, id: u32) {
        let file = {
            let state = self.lock();
            let chat = state.chats.get(&id);
            let empty = chat.filter(|c| c.talk.as_ref().is_some_and(|t| t.book.is_empty()));
            empty.and_then(|c| c.record.more.transcript.clone())
        };
        let Some(file) = file else { return };
        // The reason could name the file; that it failed is enough.
        let book = recalled(&file).unwrap_or_else(|_| {
            let mut book = Book::default();
            book.note("Skanda could not read what was said before.");
            book
        });
        let mut state = self.lock();
        if let Some(talk) = state.chats.get_mut(&id).and_then(|c| c.talk.as_mut())
            && talk.book.is_empty()
        {
            talk.book = book;
            state.reset_windows(id);
        }
    }

    /// Passes on what the agent writes, until it has ended.
    fn read_talk(self: &Arc<Self>, id: u32, tag: &str, from: &Path, over: Sender<()>) {
        let Ok(mut pipe) = File::open(from) else {
            return;
        };
        {
            let mut state = self.lock();
            let chat = state.chats.get_mut(&id);
            if let Some(talk) = chat.and_then(|c| c.talk.as_mut())
                && talk.run.as_ref().is_some_and(|r| r.tag == tag)
                && talk.state == STARTING
            {
                talk.state = OPEN;
                state.talk_state(id);
            }
        }
        let (mut lines, mut buf) = (Lines::default(), vec![0; 64 << 10]);
        loop {
            match pipe.read(&mut buf) {
                Ok(0) => break,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => break,
                Ok(read) => {
                    for line in lines.take(&buf[..read]) {
                        self.heard(id, tag, &line);
                    }
                }
            }
        }
        drop(over);
        // One that says nothing any more but stays would keep the chat waiting.
        thread::sleep(PATIENCE[0]);
        let state = self.lock();
        if let Some(chat) = state.chats.get(&id) {
            let run = chat.talk.as_ref().and_then(|t| t.run.as_ref());
            if run.is_some_and(|r| r.tag == tag && r.over.is_some()) {
                chat.pty.end_front(false);
            }
        }
    }

    fn heard(self: &Arc<Self>, id: u32, tag: &str, line: &Line) {
        let mut state = self.lock();
        let Some(chat) = state.chats.get_mut(&id) else {
            return;
        };
        let Some(talk) = &mut chat.talk else { return };
        let Some(run) = talk.run.as_mut().filter(|r| r.tag == tag) else {
            return;
        };
        run.heard = true;
        let asked = talk.book.asks();
        let mut turn = None;
        let mut partial = false;
        match line {
            Line::TooLong => talk
                .book
                .note("Claude Code sent something that is too long to show."),
            Line::Said(said) => {
                partial = said["type"] == "stream_event";
                let heard = talk.book.hear(said);
                turn = heard.turn;
                if let Some(reply) = heard.reply {
                    let _ = talk.tell(reply);
                }
            }
        }
        if !partial {
            state.tell_windows(id);
        } else if !std::mem::replace(&mut talk.planned, true) {
            let hub = self.clone();
            thread::spawn(move || {
                thread::sleep(CALM);
                let mut state = hub.lock();
                if let Some(talk) = state.chats.get_mut(&id).and_then(|c| c.talk.as_mut()) {
                    talk.planned = false;
                }
                state.tell_windows(id);
            });
        }
        let Ok(chat) = state.chat(id) else { return };
        if chat.turned(turn, asked) {
            if matches!(turn, Some(Turn::Done | Turn::Failed | Turn::Stopped)) {
                state.recount(self, id);
            }
            state.publish();
        }
    }
}

/// Hands lines to the agent. Ends, and so ends its input, when the talk does.
fn write_lines(to: &Path, lines: &Receiver<Value>) {
    // Waits until the shell opens the other end.
    let Ok(mut pipe) = File::options().write(true).open(to) else {
        return;
    };
    for line in lines {
        let mut line = line.to_string();
        line.push('\n');
        if pipe.write_all(line.as_bytes()).is_err() {
            return;
        }
    }
}

impl State {
    /// A window has gone.
    pub(super) fn talks_left(&mut self, client: u64) {
        for talk in self.chats.values_mut().filter_map(|c| c.talk.as_mut()) {
            talk.viewers.remove(&client);
        }
    }

    pub(super) fn sees_talk(&self, client: u64, id: u32) -> bool {
        let talk = self.chats.get(&id).and_then(|c| c.talk.as_ref());
        talk.is_some_and(|t| t.viewers.contains(&client))
    }

    /// The talk of a chat that is opened. Without an agent to start it has
    /// ended, and shows what was said.
    pub(super) fn open_talk(&mut self, hub: &Arc<Hub>, id: u32) -> Result<(), Error> {
        let chat = self.chats.get_mut(&id).ok_or_else(no_chat)?;
        if !chat.record.more.talk {
            return Ok(());
        }
        let mut talk = Talk::starting();
        if chat.first.is_none() {
            talk.end("Claude Code does not run here at the moment.");
            let hub = hub.clone();
            thread::spawn(move || hub.recall(id));
        }
        chat.talk = Some(talk);
        Ok(())
    }
}

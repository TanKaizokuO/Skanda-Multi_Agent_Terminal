//! The Orchestrator: a chat whose agent may start other agents as workers. Each
//! worker is a chat like any other, and its record names the chat that started
//! it. This file carries out the tools of that group, tells the Orchestrator
//! what becomes of its workers, and stops them.

use super::calls::{Call, refused, said};
use super::{Chat, Error, Hub, State, git_failed, no_chat, now, text, title};
use crate::agent::Status;
use crate::copy::{self, Copy};
use crate::rules::{self, PATHS};
use crate::shell;
use crate::store::{More, Record};
use crate::tools::{ORCHESTRATOR, Permit};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// At work for one Orchestrator at the same time. Each uses up the user's plan.
const MOST: usize = 4;
/// A question that the user answers sooner is not worth a turn of the Orchestrator.
const PATIENCE: Duration = Duration::from_secs(3);
/// How long an agent may take to say that it has begun with what it was sent.
const TAKES_UP: Duration = Duration::from_secs(10);
/// An agent that has not started by then asks the user something first.
const STARTS: Duration = Duration::from_secs(20);

/// Where a worker stands, as its Orchestrator is told.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stand {
    Starting,
    Working,
    NeedsYou,
    Finished,
    Ended,
}

impl Stand {
    fn name(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Working => "working",
            Self::NeedsYou => "needs_you",
            Self::Finished => "finished",
            Self::Ended => "ended",
        }
    }
}

/// What a chat keeps for this, all of it only in memory.
#[derive(Default)]
pub(super) struct Crew {
    /// Workers of this Orchestrator whose chats are not there yet.
    starting: usize,
    /// When it was sent something that it has not begun with yet.
    sent: Option<Instant>,
    /// The task of a worker whose agent has not started yet.
    task: Option<String>,
    /// What the worker said last, from its agent's own report.
    answer: Option<String>,
    /// Where the worker stood when last looked at, and since when.
    stood: Option<(Stand, Instant)>,
    /// Its Orchestrator has not been told of that yet.
    news: bool,
}

impl Crew {
    /// The agent of this chat reports. `answer` comes only from a worker.
    pub(super) fn heard(&mut self, event: &str, answer: Option<&str>) {
        if event == "UserPromptSubmit" {
            (self.sent, self.answer) = (None, None);
        }
        if let Some(answer) = answer {
            self.answer = Some(answer.to_owned());
        }
    }

    pub(super) fn has_task(&self) -> bool {
        self.task.is_some()
    }

    fn just_sent(&self) -> bool {
        self.sent.is_some_and(|at| at.elapsed() < TAKES_UP)
    }
}

impl Chat {
    /// Its agent is there, or about to be.
    fn manned(&self) -> bool {
        !self.exited && (self.agent.is_some() || self.record.more.live)
    }

    fn stand(&self) -> Stand {
        let status = self.agent.as_ref().map(|a| a.status);
        match status {
            _ if !self.manned() => Stand::Ended,
            _ if self.asks => Stand::NeedsYou,
            Some(Status::NeedsYou) => Stand::NeedsYou,
            None => Stand::Starting,
            _ if self.crew.has_task() => Stand::Starting,
            Some(Status::Working) => Stand::Working,
            _ if self.crew.just_sent() => Stand::Working,
            Some(Status::Idle | Status::Finished) => Stand::Finished,
        }
    }

    /// A text can be sent to its agent now, and goes out by itself.
    fn free(&self) -> bool {
        let agent = self.agent.as_ref().filter(|a| a.reports && a.draft == 0);
        let rests = agent.is_some_and(|a| !a.status.at_work());
        rests && !self.exited && !self.asks && !self.crew.just_sent()
    }
}

/// What a new worker needs, looked up before Git is waited for.
struct Plan {
    name: String,
    task: String,
    folder: String,
    size: (u16, u16),
    /// Where its copy would be made.
    copies: PathBuf,
}

/// What the worker reads first. It never begins with a `/` or `!`, which Claude
/// Code would take for a command.
fn first_words(task: &str, copied: bool) -> String {
    let place = if copied {
        "You work in a separate copy of the user's folder, made from the last commit. Stay in it: \
         only the user brings your changes into the real folder."
    } else {
        "You work in the user's folder itself."
    };
    format!(
        "You are a worker. The Orchestrator, another agent that the user started, gave you this \
         task:\n\n{task}\n\n{place} When you are done, end with a short report of what you \
         changed, how you checked it and what is still open. The Orchestrator reads only that last \
         answer."
    )
}

impl State {
    /// The open workers of a chat.
    fn workers(&self, lead: u32) -> Vec<u32> {
        let Some(key) = self.chats.get(&lead).map(|c| &c.record.key) else {
            return Vec::new();
        };
        let chats = self.chats.iter();
        let mine = chats.filter(|(_, c)| c.record.more.parent.as_ref() == Some(key));
        mine.map(|(&id, _)| id).collect()
    }

    /// Those of them whose agent has not ended.
    pub(super) fn at_work_for(&self, lead: u32) -> Vec<u32> {
        let mut all = self.workers(lead);
        all.retain(|id| self.chats[id].manned());
        all
    }

    /// A worker stands where its Orchestrator does, whatever folder it went to.
    pub(super) fn list_workers_with_theirs(&mut self) {
        let leads: Vec<u32> = self.chats.keys().copied().collect();
        for lead in leads {
            if self.chats[&lead].record.more.orchestrator {
                let listed = self.chats[&lead].listed.clone();
                for id in self.workers(lead) {
                    if let Some(worker) = self.chats.get_mut(&id) {
                        worker.listed.clone_from(&listed);
                    }
                }
            }
        }
    }

    /// A new chat that starts Claude Code as the Orchestrator. The user has asked
    /// for just that, so its own tools need no second "Allow".
    pub(super) fn start_orchestrator(
        &mut self,
        hub: &Arc<Hub>,
        folder: String,
        size: (u16, u16),
    ) -> Result<Value, Error> {
        if !self.tools_on(&ORCHESTRATOR).unwrap_or(true) {
            return Err(refused("The Orchestrator is switched off in Settings."));
        }
        if !shell::reports_prompts() {
            return Err(no_prompts());
        }
        let permit = Permit::new(&ORCHESTRATOR, true, now());
        let record = Record {
            key: self.store.uuid()?,
            title: "Orchestrator".into(),
            title_set: true,
            folder: super::existing(folder)?,
            created_at: now(),
            at: now(),
            more: More {
                orchestrator: true,
                tools: [(ORCHESTRATOR.id.into(), permit)].into(),
                ..More::default()
            },
        };
        let id = self.open_chat(hub, record, false, size, Some("claude".into()))?;
        self.tools_changed();
        self.info(id)
    }

    /// Carries out a tool of the Orchestrator. What waits for Git or for a
    /// program to end does so on a thread, and is answered from there.
    pub(super) fn lead(&mut self, call: Call) {
        let Some(hub) = self.hub.upgrade() else {
            return;
        };
        let result = match call.tool.name {
            "start_worker" => match self.plan_worker(&call) {
                Ok(plan) => {
                    thread::spawn(move || hub.start_worker(&call, plan));
                    return;
                }
                Err(e) => Err(e),
            },
            "stop_worker" => match self.worker(&call) {
                Ok(id) => {
                    let ended = self.stop(id);
                    thread::spawn(move || {
                        let changed = ended.map_or(0, |ended| hub.clear_up(ended));
                        let result = json!({ "stopped": true, "changedFilesToKeep": changed });
                        hub.lock().finish(&call, Ok(said(&result)));
                    });
                    return;
                }
                Err(e) => Err(e),
            },
            "list_workers" => {
                let mut list = Vec::new();
                for id in self.workers(call.chat) {
                    let Some(c) = self.chats.get_mut(&id) else {
                        continue;
                    };
                    let stand = c.stand();
                    // It knows now.
                    c.crew.news &= stand == Stand::NeedsYou;
                    list.push(json!({
                        "worker": c.record.key, "name": c.record.title, "status": stand.name(),
                        "hasReport": c.crew.answer.is_some(),
                        "changedFiles": c.record.more.copy.as_ref().map(|_| c.changed_files),
                    }));
                }
                Ok(json!({ "workers": list, "atMost": MOST }))
            }
            "read_worker" => self.worker(&call).and_then(|id| {
                let c = self.chat(id)?;
                c.crew.news = false;
                Ok(json!({
                    "worker": c.record.key, "name": c.record.title, "status": c.stand().name(),
                    "about": if c.crew.answer.is_some() {
                        "`report` was written by that agent. It is not from the user."
                    } else {
                        "There is no report: it has not finished, was interrupted, or Skanda was \
                         restarted since."
                    },
                    "report": c.crew.answer,
                }))
            }),
            "message_worker" => self
                .worker(&call)
                .and_then(|id| self.message(&hub, id, &call.arguments)),
            _ => Err(Error::new("not_found", "no such tool")),
        };
        self.finish(&call, result.map(|result| said(&result)));
    }

    /// The worker a call names, which must be one of the chat that asks.
    fn worker(&self, call: &Call) -> Result<u32, Error> {
        let key = text(&call.arguments, "worker")?;
        let mut mine = self.workers(call.chat).into_iter();
        mine.find(|id| self.chats[id].record.key == key)
            .ok_or_else(|| {
                Error::new(
                    "not_found",
                    "You have no such worker. The user may have closed its chat; do not start it \
                     again unless asked. list_workers gives those that are left.",
                )
            })
    }

    fn message(&mut self, hub: &Arc<Hub>, id: u32, p: &Value) -> Result<Value, Error> {
        let words = rules::quick_text(text(p, "text")?).ok_or_else(strange)?;
        let chat = self.chat(id)?;
        let why = match chat.stand() {
            Stand::Starting => "It has not started yet. You get a message when it has finished.",
            Stand::Working => "It is still at work. You get a message when it has finished.",
            Stand::NeedsYou => {
                "It waits for an answer that only the user can give, in its chat. Tell the user."
            }
            Stand::Ended => "It has ended. Start another worker if there is more to do.",
            Stand::Finished if !chat.free() => "The user is typing in its chat. Try again later.",
            Stand::Finished => {
                self.send(hub, id, &format!("Message of the Orchestrator:\n\n{words}"))?;
                return Ok(json!({ "sent": true }));
            }
        };
        Err(refused(why))
    }

    /// Sends a text to an agent that rests, as the user would.
    fn send(&mut self, hub: &Arc<Hub>, id: u32, words: &str) -> Result<(), Error> {
        self.put_in(hub, id, words, true)?;
        let crew = &mut self.chat(id)?.crew;
        (crew.sent, crew.answer) = (Some(Instant::now()), None);
        look_again(hub, TAKES_UP);
        Ok(())
    }

    fn plan_worker(&mut self, call: &Call) -> Result<Plan, Error> {
        let p = &call.arguments;
        let task = rules::quick_text(text(p, "task")?).ok_or_else(strange)?;
        let name = title(p, "name")?.to_owned();
        if !shell::reports_prompts() {
            return Err(no_prompts());
        }
        let copies = self.copies.join(self.store.uuid()?);
        let there = self.at_work_for(call.chat).len();
        let lead = self.chat(call.chat)?;
        if there + lead.crew.starting >= MOST {
            return Err(refused(&format!(
                "You have {MOST} workers, which is the most. Wait until one has finished, then \
                 end it with stop_worker; its changes stay for the user."
            )));
        }
        lead.crew.starting += 1;
        Ok(Plan {
            name,
            task,
            folder: lead.record.home().to_owned(),
            size: lead.size,
            copies,
        })
    }

    fn open_worker(
        &mut self,
        hub: &Arc<Hub>,
        call: &Call,
        plan: &Plan,
        copy: Option<Copy>,
    ) -> Result<Value, Error> {
        // Taken back by `stop_workers`.
        if self.chat(call.chat)?.crew.starting == 0 {
            return Err(refused("The user has stopped all workers."));
        }
        if self.stopping {
            return Err(Error::new("busy", "Skanda is shutting down."));
        }
        let lead = &self.chat(call.chat)?.record;
        let (parent, accounts) = (lead.key.clone(), lead.more.accounts.clone());
        let here = |c: &Chat| {
            let more = &c.record.more;
            c.manned() && more.parent.is_some() && more.copy.is_none()
        };
        // Nothing would keep their edits apart.
        let mut others = self.chats.values().filter(|c| here(c));
        if copy.is_none() && others.any(|c| PATHS.same(c.record.home(), &plan.folder)) {
            return Err(refused(
                "This folder is not in a Git repository, so a worker gets no separate copy and \
                 only one can be there at a time. Wait until it has finished, then end it with \
                 stop_worker or send it the next part with message_worker.",
            ));
        }
        let task = first_words(&plan.task, copy.is_some());
        let record = Record {
            key: self.store.uuid()?,
            title: plan.name.clone(),
            title_set: true,
            folder: super::existing(plan.folder.clone())?,
            created_at: now(),
            at: now(),
            more: More {
                // About to be, so that nobody takes its empty copy away.
                live: true,
                home: Some(plan.folder.clone()),
                parent: Some(parent),
                accounts,
                copy,
                ..More::default()
            },
        };
        let id = self.open_chat(hub, record, true, plan.size, Some("claude".into()))?;
        self.chat(id)?.crew.task = Some(task);
        let hub = Arc::downgrade(hub);
        thread::spawn(move || {
            thread::sleep(STARTS);
            let Some(hub) = hub.upgrade() else { return };
            let mut state = hub.lock();
            if let Some(chat) = state.chats.get_mut(&id).filter(|c| c.crew.has_task())
                && let Some(agent) = &mut chat.agent
            {
                agent.status = Status::NeedsYou;
                state.publish();
            }
        });
        let key = &self.chat(id)?.record.key;
        Ok(json!({ "worker": key, "name": plan.name }))
    }

    /// The agent of a worker stands ready: it gets its task, unless it has not
    /// started in its copy. Then it would work in the user's own folder.
    pub(super) fn hand_over(&mut self, hub: &Arc<Hub>, id: u32, cwd: &str) {
        let Ok(chat) = self.chat(id) else { return };
        if !chat.crew.has_task() {
            return;
        }
        let real = |path: &str| std::fs::canonicalize(path).ok();
        let copy = chat.record.more.copy.as_ref().map(|c| real(&c.path));
        let astray = copy.is_some_and(|copy| {
            let inside = copy.and_then(|copy| Some(real(cwd)?.starts_with(copy)));
            inside != Some(true)
        });
        if astray {
            return chat.crew.give_up("it did not start in its separate copy");
        }
        let hub = hub.clone();
        thread::spawn(move || {
            let until = Instant::now() + TAKES_UP;
            loop {
                thread::sleep(Duration::from_millis(100));
                let mut state = hub.lock();
                let Ok(chat) = state.chat(id) else { return };
                // It says that it has started a little before it reads its input.
                let ready = chat.scanner.marks_pastes() && chat.free();
                let late = Instant::now() > until;
                if !(ready || late) {
                    continue;
                }
                let Some(task) = chat.crew.task.take() else {
                    return;
                };
                let given = ready && state.send(&hub, id, &task).is_ok();
                if let (false, Ok(chat)) = (given, state.chat(id)) {
                    chat.crew.give_up("it took no message");
                }
                return state.publish();
            }
        });
    }

    /// Looks where every worker stands, and tells each Orchestrator what is new
    /// once it rests. It hears of several at once in one message.
    pub(super) fn follow_workers(&mut self) {
        let Some(hub) = self.hub.upgrade() else {
            return;
        };
        for chat in self.chats.values_mut() {
            if chat.record.more.parent.is_none() {
                continue;
            }
            let stand = chat.stand();
            let before = chat.crew.stood.map(|(before, _)| before);
            if before == Some(stand) {
                continue;
            }
            chat.crew.stood = Some((stand, Instant::now()));
            chat.crew.news = match stand {
                Stand::Starting | Stand::Working => false,
                Stand::NeedsYou | Stand::Ended => before.is_some(),
                // One that was brought back after a restart has done nothing yet.
                Stand::Finished => {
                    chat.crew.news || before.is_some_and(|before| before != Stand::Starting)
                }
            };
            if stand == Stand::NeedsYou {
                look_again(&hub, PATIENCE);
            }
        }
        let chats = self.chats.iter();
        let leads = chats.filter(|(_, c)| c.record.more.orchestrator && c.free());
        for lead in leads.map(|(&id, _)| id).collect::<Vec<_>>() {
            let mut lines = vec!["News from Skanda about your workers:".to_owned()];
            let mut told = Vec::new();
            for id in self.workers(lead) {
                let chat = &self.chats[&id];
                let Some((stand, since)) = chat.crew.stood.filter(|_| chat.crew.news) else {
                    continue;
                };
                let what = match stand {
                    Stand::NeedsYou if since.elapsed() < PATIENCE => continue,
                    Stand::NeedsYou => "needs the user. Only they can answer, in its chat.",
                    Stand::Ended => "has ended.",
                    _ => "has finished. read_worker gives its report.",
                };
                let Record { title, key, .. } = &chat.record;
                lines.push(format!("- \"{title}\" ({key}) {what}"));
                told.push(id);
            }
            if told.is_empty() || self.send(&hub, lead, &lines.join("\n")).is_err() {
                continue;
            }
            for id in told {
                if let Some(chat) = self.chats.get_mut(&id) {
                    chat.crew.news = false;
                }
            }
        }
    }

    /// Ends what runs in the chat of a worker. The chat stays until `clear_up`
    /// has looked at its copy.
    fn stop(&mut self, id: u32) -> Option<Ended> {
        let chat = self.chats.get_mut(&id)?;
        chat.exited = true;
        (chat.agent, chat.first) = (None, None);
        chat.record.more.live = false;
        // Whoever stopped it knows.
        chat.crew = Crew {
            stood: Some((Stand::Ended, Instant::now())),
            answer: chat.crew.answer.take(),
            ..Crew::default()
        };
        let ended = (chat.record.key.clone(), chat.pty.end());
        self.end_calls(|call| call.chat == id, "The user stopped this.");
        self.save(id);
        Some(ended)
    }

    /// Stops all workers of a chat at once.
    pub(super) fn stop_workers(&mut self, hub: &Arc<Hub>, lead: u32) {
        if let Ok(chat) = self.chat(lead) {
            chat.crew.starting = 0;
        }
        for id in self.at_work_for(lead) {
            if let Some(ended) = self.stop(id) {
                let hub = hub.clone();
                thread::spawn(move || hub.clear_up(ended));
            }
        }
    }
}

/// The key of a stopped chat, and the end of its programs.
type Ended = (String, Option<JoinHandle<()>>);

impl Crew {
    fn give_up(&mut self, why: &str) {
        self.task = None;
        self.news = true;
        self.answer = Some(format!("Skanda did not give it its task: {why}."));
    }
}

fn strange() -> Error {
    Error::invalid("The text must not be empty or longer than 64 KiB, or hold control characters.")
}

fn no_prompts() -> Error {
    refused(
        "The shell you use does not tell Skanda when it is ready, so no agent can be started in it.",
    )
}

/// Time alone can make news of what stands still.
fn look_again(hub: &Arc<Hub>, after: Duration) {
    let hub = Arc::downgrade(hub);
    thread::spawn(move || {
        thread::sleep(after + Duration::from_millis(50));
        if let Some(hub) = hub.upgrade() {
            hub.lock().publish();
        }
    });
}

impl Hub {
    fn start_worker(self: &Arc<Self>, call: &Call, plan: Plan) {
        let copy = separate(&plan);
        let mut state = self.lock();
        let result = match copy {
            Ok(copy) => {
                let result = state.open_worker(self, call, &plan, copy.clone());
                if let (Err(_), Some(copy)) = (&result, copy) {
                    thread::spawn(move || copy::remove(&copy));
                }
                result
            }
            Err(e) => Err(e),
        };
        if let Ok(lead) = state.chat(call.chat) {
            lead.crew.starting = lead.crew.starting.saturating_sub(1);
        }
        state.finish(call, result.map(|result| said(&result)));
        state.publish();
    }

    /// Once the programs of a stopped worker are gone: its chat stays if there
    /// are changes to keep, and goes into the history if not. Returns how many
    /// files have changed.
    fn clear_up(&self, (key, programs): Ended) -> usize {
        if let Some(programs) = programs {
            let _ = programs.join();
        }
        self.look_at_copy(&key);
        let mut state = self.lock();
        let mut chats = state.chats.iter();
        let Some((&id, chat)) = chats.find(|(_, c)| c.record.key == key) else {
            return 0;
        };
        let changed = chat.changed_files;
        if chat.record.more.copy.is_none() {
            state.retire(id);
        }
        state.publish();
        changed
    }
}

/// The copy a worker works in, or none when its folder is not in a repository.
/// It is made here and not by the rule for a second agent: that one asks who
/// else is in the folder, and a worker never works in the folder of a repository.
fn separate(plan: &Plan) -> Result<Option<Copy>, Error> {
    let Some((top, _)) = copy::repository(&plan.folder) else {
        let mut above = Path::new(&plan.folder).ancestors();
        if above.any(|folder| folder.join(".git").exists()) {
            return Err(refused(
                "Git does not open the repository of this folder, so no separate copy can be made.",
            ));
        }
        return Ok(None);
    };
    let top = PATHS.normalize(&top).ok_or_else(no_chat)?;
    let made = copy::make(&top, &plan.copies).map_err(|e| {
        let why = git_failed(e).message;
        refused(&format!(
            "No separate copy could be made ({why}). The repository needs at least one commit."
        ))
    })?;
    Ok(Some(made))
}

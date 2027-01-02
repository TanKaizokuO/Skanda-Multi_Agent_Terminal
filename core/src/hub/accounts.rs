//! Accounts of the user with Claude Code and Codex. An account is a folder of
//! its own in which that program keeps its sign-in, its settings and its
//! conversations. All that is done here is to name the folder when the program
//! starts: nothing of it is ever deleted, and nothing in it is opened but the
//! conversation of a chat that is shown as a talk, which is only read.

use super::{Error, Hub, State, chat_id, flag, no_chat, now, text, title};
use crate::agent::{self, Status};
use crate::os;
use crate::proto::event;
use crate::shell;
use crate::store::{Account, More, Record};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

/// The agents that can have several, and the variable each one reads.
const AGENTS: [(&str, &str); 2] = [("claude", "CLAUDE_CONFIG_DIR"), ("codex", "CODEX_HOME")];
/// After a limit Claude Code still writes down the conversation for a moment.
const WRITES: Duration = Duration::from_secs(1);

/// The account without a folder of its own: what the user's shell gives.
pub(super) const NORMAL: &str = "";

pub(super) struct Accounts {
    /// Holds the folder of each account, by its id.
    folder: PathBuf,
    /// Those that hit a limit and have not finished an answer since. Only for
    /// Claude Code, and only in memory.
    spent: BTreeSet<String>,
}

impl Accounts {
    pub(super) fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            spent: BTreeSet::new(),
        }
    }
}

fn variable(agent: &str) -> Option<&'static str> {
    AGENTS
        .iter()
        .find(|(a, _)| *a == agent)
        .map(|(_, name)| *name)
}

fn agent_of(p: &Value) -> Result<&str, Error> {
    let agent = text(p, "agent")?;
    variable(agent)
        .map(|_| agent)
        .ok_or_else(|| Error::invalid("agent must be claude or codex"))
}

fn no_account() -> Error {
    Error::new("not_found", "no such account")
}

/// What brings the conversation of a chat back, with the account it has now.
pub(super) fn resume(more: &More) -> Option<String> {
    let agent = more.agent.as_deref()?;
    // A conversation from before there were accounts is in the normal one.
    let account = more.accounts.get(agent).map_or(NORMAL, String::as_str);
    match &more.transcript {
        Some(file) if agent::account_of(file) != account => agent::carry_command(file),
        _ => agent::resume_command(agent, more.session.as_deref()?),
    }
}

impl State {
    /// `Accounts` of PROTOCOL.md.
    pub(super) fn accounts_view(&self) -> Value {
        let list = self.store.accounts().unwrap_or_default();
        let list: Vec<Value> = list.iter().map(|a| self.account_view(a)).collect();
        let chosen = AGENTS.map(|(agent, _)| (agent.to_owned(), self.chosen(agent).into()));
        json!({
            "list": list,
            "chosen": serde_json::Map::from_iter(chosen),
            "switch": self.store.accounts_switch().unwrap_or(false),
        })
    }

    fn account_view(&self, account: &Account) -> Value {
        let folder = self.accounts.folder.join(&account.id);
        json!({ "id": account.id, "agent": account.agent, "name": account.name, "folder": folder })
    }

    /// The account for new chats.
    fn chosen(&self, agent: &str) -> String {
        let chosen = self.store.account_chosen(agent).ok().flatten();
        chosen.unwrap_or_else(|| NORMAL.to_owned())
    }

    fn accounts_changed(&mut self) {
        let data = json!({ "accounts": self.accounts_view() });
        self.events.push(event("accounts.updated", data));
    }

    /// The account a request names, which must be one of that agent.
    fn named(&self, p: &Value, agent: &str) -> Result<String, Error> {
        let id = text(p, "account")?;
        let known = |a: &Account| a.id == id && a.agent == agent;
        if id == NORMAL || self.store.accounts()?.iter().any(known) {
            return Ok(id.to_owned());
        }
        Err(no_account())
    }

    pub(super) fn account_call(
        &mut self,
        hub: &Arc<Hub>,
        method: &str,
        p: &Value,
    ) -> Result<Value, Error> {
        let answer = match method {
            "account.add" => {
                let account = Account {
                    id: self.store.uuid()?,
                    agent: agent_of(p)?.to_owned(),
                    name: title(p, "name")?.to_owned(),
                };
                let folder = self.accounts.folder.join(&account.id);
                let made = os::private_dir(&self.accounts.folder, true)
                    .and_then(|()| os::private_dir(&folder, true));
                made.map_err(|e| Error::new("failed", e.to_string()))?;
                self.store.add_account(&account)?;
                self.account_view(&account)
            }
            "account.rename" => {
                if !self
                    .store
                    .rename_account(text(p, "id")?, title(p, "name")?)?
                {
                    return Err(no_account());
                }
                json!({})
            }
            // Off the list only. Its folder holds a sign-in and conversations.
            "account.remove" => {
                self.store.remove_account(text(p, "id")?)?;
                json!({})
            }
            "account.choose" => {
                let agent = agent_of(p)?;
                let account = self.named(p, agent)?;
                self.store.choose_account(agent, &account)?;
                json!({})
            }
            "account.switch" => {
                self.store.set_accounts_switch(flag(p, "on")?)?;
                json!({})
            }
            _ => return self.open_account(hub, p),
        };
        self.accounts_changed();
        Ok(answer)
    }

    /// A new chat that starts the agent with an account, to sign in there.
    fn open_account(&mut self, hub: &Arc<Hub>, p: &Value) -> Result<Value, Error> {
        let id = text(p, "id")?;
        let mut all = self.store.accounts()?.into_iter();
        let account = all.find(|a| a.id == id).ok_or_else(no_account)?;
        if !shell::reports_prompts() {
            return Err(no_integration());
        }
        let folder = self.main_folder.clone();
        let record = Record {
            key: self.store.uuid()?,
            title: account.name,
            title_set: true,
            folder: super::existing(folder.unwrap_or_else(|| self.home.clone()))?,
            created_at: now(),
            at: now(),
            more: More {
                accounts: [(account.agent.clone(), account.id)].into(),
                ..More::default()
            },
        };
        let id = self.open_chat(hub, record, false, super::size(p)?, Some(account.agent))?;
        self.info(id)
    }

    /// `agent.account`: the variable an agent that is about to start needs, and
    /// its value. Nothing for the normal account. The first start settles the
    /// account of a chat, so that it stays the same whatever is chosen later.
    pub(super) fn account_for(&mut self, p: &Value) -> Result<Value, Error> {
        let (key, agent) = (text(p, "key")?, text(p, "agent")?);
        let Some(variable) = variable(agent) else {
            return Ok(json!({}));
        };
        let chosen = self.chosen(agent);
        let chats = self.chats.iter_mut();
        let (&id, chat) = chats
            .into_iter()
            .find(|(_, c)| c.record.key == key)
            .ok_or_else(no_chat)?;
        let more = &mut chat.record.more;
        let settled = more.accounts.get(agent).cloned();
        let account = settled.clone().unwrap_or_else(|| {
            // A conversation from before there were accounts is in the normal one.
            let old = more.agent.as_deref() == Some(agent) && more.session.is_some();
            if old { NORMAL.to_owned() } else { chosen }
        });
        // `codex login` is no work of the chat yet.
        if p["aside"] != true {
            chat.account = Some(account.clone());
            if settled.is_none() {
                more.accounts.insert(agent.to_owned(), account.clone());
                self.save(id);
            }
        }
        if account == NORMAL {
            return Ok(json!({}));
        }
        let folder = self.accounts.folder.join(account);
        // Codex wants it to be there. If it cannot be, the agent says so itself:
        // without the variable it would go on with another account.
        if let Err(e) = os::private_dir(&folder, true) {
            eprintln!("core: the folder of an account: {e}");
        }
        Ok(json!({ "variable": variable, "folder": folder }))
    }

    /// `chat.setAccount`: for the next start of that agent in the chat, or with
    /// `resume` at once, with the conversation it has.
    pub(super) fn set_account(&mut self, p: &Value) -> Result<Value, Error> {
        let (id, agent) = (chat_id(p)?, agent_of(p)?);
        let account = self.named(p, agent)?;
        let mut ended = true;
        if !p["resume"].is_null() && flag(p, "resume")? {
            ended = self.carry_on(id, &account)?;
        } else {
            let more = &mut self.chat(id)?.record.more;
            more.accounts.insert(agent.to_owned(), account);
            self.save(id);
        }
        Ok(json!({ "chat": self.info(id)?, "ended": ended }))
    }

    /// Ends Claude Code in a chat and starts it again with another account and
    /// the same conversation, once the prompt is back. `false` where it cannot be
    /// ended from here: then that waits until the user has left it.
    fn carry_on(&mut self, id: u32, account: &str) -> Result<bool, Error> {
        let chat = self.chat(id)?;
        let agent = chat.agent.as_ref();
        if chat.exited || agent.is_some_and(|a| a.id != "claude") {
            return Err(Error::new("no_agent", "Claude Code does not run here"));
        }
        // After a limit an Enter in its menu looks like work.
        let works = !chat.limited && agent.is_some_and(|a| a.status == Status::Working);
        if works || (agent.is_none() && chat.busy()) {
            return Err(Error::new("busy", "something is still running"));
        }
        if !chat.integrated {
            return Err(no_integration());
        }
        if chat.changes_view() {
            return Err(Error::new("busy", "this chat is about to go on"));
        }
        let mut more = chat.record.more.clone();
        more.accounts.insert("claude".into(), account.to_owned());
        let line = resume(&more).ok_or_else(|| {
            Error::new("no_conversation", "there is no conversation to go on with")
        })?;
        more.live = true;
        chat.record.more = more;
        chat.limited = false;
        let mut ended = true;
        if chat.agent.is_none() {
            self.go_on(id, line);
        } else {
            chat.first = Some(line);
            ended = chat.pty.end_front(false);
        }
        self.save(id);
        Ok(ended)
    }

    /// The agent of a chat reports. `limit` is there when a limit has stopped
    /// it, and says whether that is certain: see `agent::limit`.
    pub(super) fn follow_limit(&mut self, hub: &Arc<Hub>, id: u32, event: &str, p: &Value) {
        let Ok(chat) = self.chat(id) else { return };
        let limit = p["limit"].as_str();
        let account = p["transcript"].as_str().map_or(NORMAL, agent::account_of);
        chat.limited = limit.is_some();
        if event == "Stop" {
            self.accounts.spent.remove(account);
        }
        if limit.is_none() {
            return;
        }
        self.accounts.spent.insert(account.to_owned());
        let wanted = cfg!(unix) && self.store.accounts_switch().unwrap_or(false);
        if limit != Some("certain") || !wanted {
            return;
        }
        let hub = hub.clone();
        thread::spawn(move || {
            thread::sleep(WRITES);
            let mut state = hub.lock();
            state.switch_account(id);
            state.publish();
        });
    }

    /// Goes on with the first account that has not hit a limit. Without one,
    /// the question to the user stays.
    fn switch_account(&mut self, id: u32) {
        let all = self.store.accounts().unwrap_or_default();
        let others = all.into_iter().filter(|a| a.agent == "claude");
        let mut others = std::iter::once(NORMAL.to_owned()).chain(others.map(|a| a.id));
        let Some(account) = others.find(|id| !self.accounts.spent.contains(id)) else {
            return;
        };
        // The user has done something meanwhile, or would lose what they typed.
        let waits = self.chats.get(&id).is_some_and(|c| {
            let typed = c.agent.as_ref().is_some_and(|a| a.draft > 0);
            c.limited && !typed
        });
        if waits && self.carry_on(id, &account).is_ok() {
            let data = json!({ "chat": id, "account": account });
            self.events.push(event("account.switched", data));
        }
    }
}

fn no_integration() -> Error {
    Error::new(
        "refused",
        "the shell of this chat does not work with Skanda's accounts",
    )
}

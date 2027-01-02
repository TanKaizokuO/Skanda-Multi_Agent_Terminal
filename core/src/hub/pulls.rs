//! The pull request of a chat. `pull.rs` asks GitHub; here is which folder of a
//! chat it is asked for, and the way to its agent.

use super::{Hub, State, chat_id, flag, text};
use crate::agent::Status;
use crate::proto::Error;
use crate::pull;
use crate::rules::{self, PATHS};
use crate::store::Quick;
use serde_json::{Value, json};
use std::sync::Arc;

impl State {
    /// Where the shell of the chat is, or where its agent went from the main
    /// folder. A separate copy has no branch of its own, so its chat shows what
    /// the real folder does.
    fn pull_folder(&mut self, id: u32) -> Result<String, Error> {
        let main = self.main_folder.clone();
        let record = &self.chat(id)?.record;
        let at_main = main.is_some_and(|main| PATHS.same(&record.folder, &main));
        let folder = if at_main {
            record.home()
        } else {
            &record.folder
        };
        Ok(match &record.more.copy {
            Some(copy) if PATHS.within(folder, &copy.path) => copy.folder.clone(),
            _ => folder.to_owned(),
        })
    }

    /// `pull.send`: the text the user has seen, put in as a saved entry is.
    pub(super) fn send_to_agent(&mut self, hub: &Arc<Hub>, p: &Value) -> Result<Value, Error> {
        let id = chat_id(p)?;
        let text = rules::quick_text(text(p, "text")?)
            .ok_or_else(|| Error::invalid("text must be printable and no longer than 64 KiB"))?;
        // A shell would run a log line by line, and a question would take it
        // for its answer.
        match &self.chat(id)?.agent {
            None => return Err(Error::new("no_agent", "no agent runs in this chat")),
            Some(agent) if agent.status == Status::NeedsYou => {
                return Err(Error::new("busy", "answer what the agent asks first"));
            }
            Some(_) => {}
        }
        let entry = Quick {
            id: 0,
            name: String::new(),
            text,
            folder: None,
            run: true,
        };
        self.put_in(hub, id, &entry)?;
        Ok(json!({}))
    }
}

/// These wait for `gh`.
impl Hub {
    pub(super) fn get_pull(&self, p: &Value) -> Result<Value, Error> {
        let stopped = !p["stopped"].is_null() && flag(p, "stopped")?;
        let folder = self.lock().pull_folder(chat_id(p)?)?;
        Ok(json!({ "pull": self.pulls.get(&folder, stopped) }))
    }

    pub(super) fn pull_failures(&self, p: &Value) -> Result<Value, Error> {
        let folder = self.lock().pull_folder(chat_id(p)?)?;
        pull::failures(&folder).map_err(|why| Error::new("not_found", why))
    }
}

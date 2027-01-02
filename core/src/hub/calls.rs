//! Calls of agents to the tools in `tools.rs`: whether the user allows them,
//! and who carries them out. A call waits here for the user or for a window.

use super::{Chat, Client, Error, State, event, flag, json_frame, no_chat, now, text};
use crate::tools::{self, By, Group, ORCHESTRATOR, Permit, Tool, Verdict};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::thread;

pub(super) struct Call {
    /// Who asked, and the id of that request.
    client: u64,
    request: Value,
    pub(super) chat: u32,
    pub(super) tool: &'static Tool,
    pub(super) arguments: Value,
    /// The window that carries it out. Without one it waits for the user.
    window: Option<u64>,
}

#[derive(Default)]
pub(super) struct Desk {
    calls: BTreeMap<u64, Call>,
    last: u64,
    /// The windows that can ask the user, and the groups each can carry out.
    offers: BTreeMap<u64, Vec<String>>,
}

const NO_WINDOW: &str = "No Skanda window is open that can do this. Ask the user to open Skanda.";

pub(super) fn refused(why: &str) -> Error {
    Error::new("refused", why)
}

/// What a tool gives back, as MCP has it.
pub(super) fn said(result: &Value) -> Value {
    json!({ "content": [{ "type": "text", "text": result.to_string() }] })
}

fn group(p: &Value) -> Result<&'static Group, Error> {
    let id = text(p, "group")?;
    let found = tools::groups().find(|g| g.id == id);
    found.ok_or_else(|| Error::new("not_found", "no such group of tools"))
}

impl Desk {
    fn add(&mut self, call: Call) -> u64 {
        self.last += 1;
        self.calls.insert(self.last, call);
        self.last
    }
}

impl State {
    pub(super) fn tools_on(&self, group: &Group) -> Option<bool> {
        // When the switch cannot be read, it is off.
        self.store.tools_on(group.id).unwrap_or(Some(false))
    }

    /// `Tools` of PROTOCOL.md.
    pub(super) fn tools_view(&self) -> Value {
        let groups: Vec<Value> = tools::groups()
            .map(|g| {
                json!({ "id": g.id, "name": g.name, "about": g.about,
                        "on": self.tools_on(g).unwrap_or(!g.off) })
            })
            .collect();
        let mut asks: Vec<Value> = Vec::new();
        for call in self.tools.calls.values().filter(|c| c.window.is_none()) {
            let ask = json!({ "chat": call.chat, "group": call.tool.group.id });
            if !asks.contains(&ask) {
                asks.push(ask);
            }
        }
        let now = now();
        let answers = |(&id, chat): (&u32, &Chat)| {
            let permits = chat.record.more.tools.clone().into_iter();
            permits
                .filter(|(_, p)| p.stands(now))
                .map(move |(group, p)| json!({ "chat": id, "group": group, "allow": p.allow }))
                .collect::<Vec<_>>()
        };
        let answers: Vec<Value> = self.chats.iter().flat_map(answers).collect();
        json!({ "groups": groups, "asks": asks, "answers": answers })
    }

    pub(super) fn tools_changed(&mut self) {
        for (&id, chat) in &mut self.chats {
            let mut calls = self.tools.calls.values();
            chat.asks = calls.any(|c| c.chat == id && c.window.is_none());
        }
        let tools = self.tools_view();
        self.events
            .push(event("tools.updated", json!({ "tools": tools })));
    }

    pub(super) fn finish(&self, call: &Call, result: Result<Value, Error>) {
        if let Some(client) = self.clients.get(&call.client) {
            client.push_control(super::answer(&call.request, result));
        }
    }

    /// Takes calls off the desk, and says why.
    pub(super) fn end_calls(&mut self, which: impl Fn(&Call) -> bool, why: &str) {
        let ended: Vec<Call> = self
            .tools
            .calls
            .extract_if(.., |_, c| which(c))
            .map(|(_, c)| c)
            .collect();
        for call in &ended {
            self.finish(call, Err(refused(why)));
        }
        if !ended.is_empty() {
            self.tools_changed();
        }
    }

    /// After a client has gone, or has taken back its offer.
    pub(super) fn tools_left(&mut self, client: u64) {
        self.end_calls(|c| c.client == client, "");
        if self.tools.offers.remove(&client).is_some() {
            let nobody = self.tools.offers.is_empty();
            let lost = |c: &Call| c.window.map_or(nobody, |w| w == client);
            self.end_calls(lost, NO_WINDOW);
        }
    }

    /// An agent uses a tool. After `Ok` the answer is given, or will be.
    pub(super) fn tool_call(
        &mut self,
        client: &Client,
        request: &Value,
        p: &Value,
    ) -> Result<(), Error> {
        let (key, name) = (text(p, "key")?, text(p, "tool")?);
        let mut chats = self.chats.iter();
        let (&id, chat) = chats
            .find(|(_, c)| c.record.key == key)
            .ok_or_else(no_chat)?;
        let tool = tools::tools().find(|t| t.name == name);
        let tool = tool.ok_or_else(|| Error::new("not_found", "no such tool"))?;
        // Workers must not start workers, whatever the user has answered.
        if tool.group.id == ORCHESTRATOR.id && !chat.record.more.orchestrator {
            return Err(refused("Only the Orchestrator can use these tools."));
        }
        let call = Call {
            client: client.id,
            request: request.clone(),
            chat: id,
            tool,
            arguments: p["arguments"].clone(),
            window: None,
        };
        let permit = chat.record.more.tools.get(tool.group.id);
        match tools::verdict(tool.group, self.tools_on(tool.group), permit, now()) {
            Verdict::Off => Err(refused(
                "The user has switched these tools off in Skanda's settings.",
            )),
            Verdict::Never => Err(refused(
                "The user never allows these tools in this chat. Do not try again.",
            )),
            Verdict::Ask if self.tools.offers.is_empty() => Err(Error::new("no_window", NO_WINDOW)),
            Verdict::Ask => {
                self.tools.add(call);
                self.tools_changed();
                Ok(())
            }
            Verdict::Allowed => {
                self.carry_out(call);
                Ok(())
            }
        }
    }

    fn carry_out(&mut self, mut call: Call) {
        let limit = match call.tool.by {
            By::Core if call.tool.group.id == ORCHESTRATOR.id => return self.lead(call),
            By::Core => {
                let result = self.run_tool(&call);
                return self.finish(&call, result);
            }
            By::Window(limit) => limit,
        };
        let group = call.tool.group.id;
        let mut offers = self.tools.offers.iter().rev();
        let window = offers.find(|(_, groups)| groups.iter().any(|g| g == group));
        let Some(window) = window.and_then(|(id, _)| self.clients.get(id).cloned()) else {
            return self.finish(&call, Err(Error::new("no_window", NO_WINDOW)));
        };
        call.window = Some(window.id);
        let mut data = json!({ "chat": call.chat, "group": group, "tool": call.tool.name, "arguments": call.arguments });
        let id = self.tools.add(call);
        data["call"] = id.into();
        window.push_control(json_frame(&event("tool.call", data)));
        let hub = self.hub.clone();
        thread::spawn(move || {
            thread::sleep(limit);
            let Some(hub) = hub.upgrade() else { return };
            let mut state = hub.lock();
            if let Some(call) = state.tools.calls.remove(&id) {
                state.finish(
                    &call,
                    Err(Error::new("timeout", "The window did not answer in time.")),
                );
            }
        });
    }

    /// The tools that the core carries out itself.
    fn run_tool(&mut self, call: &Call) -> Result<Value, Error> {
        let result = match call.tool.name {
            "list_chats" => {
                let chats = self.chats.iter().map(|(&id, c)| {
                    let c = c.info(id);
                    json!({ "id": id, "title": c.title, "folder": c.folder, "agent": c.agent,
                            "status": c.status, "you": id == call.chat })
                });
                chats.collect()
            }
            "read_chat" => {
                let id = super::chat_id(&call.arguments)?;
                let c = self.chats.get(&id).ok_or_else(no_chat)?.info(id);
                json!({ "id": id, "title": c.title, "folder": c.folder, "currentFolder": c.cwd,
                        "agent": c.agent, "status": c.status, "you": id == call.chat,
                        "separateCopy": c.copy, "load": c.load,
                        "createdAt": c.created_at, "lastUsedAt": c.last_used_at })
            }
            _ => return Err(Error::new("not_found", "no such tool")),
        };
        Ok(said(&result))
    }

    /// The user's answer. `ask` refuses what waits now, and asks again next time.
    fn permit(&mut self, p: &Value) -> Result<(), Error> {
        let (id, group, answer) = (super::chat_id(p)?, group(p)?, text(p, "answer")?);
        let permit = match answer {
            "allow" | "never" => Some(Permit::new(group, answer == "allow", now())),
            "ask" => None,
            _ => return Err(Error::invalid("answer must be ask, allow or never")),
        };
        let permits = &mut self.chat(id)?.record.more.tools;
        match permit {
            Some(permit) => permits.insert(group.id.into(), permit),
            None => permits.remove(group.id),
        };
        self.save(id);
        let asked = |c: &Call| c.chat == id && c.tool.group.id == group.id && c.window.is_none();
        let calls = self.tools.calls.extract_if(.., |_, c| asked(c));
        let calls: Vec<Call> = calls.map(|(_, c)| c).collect();
        // First, so that the chat no longer needs the user when a tool looks.
        self.tools_changed();
        for call in calls {
            if answer == "allow" {
                self.carry_out(call);
            } else {
                self.finish(&call, Err(refused("The user did not allow this.")));
            }
        }
        Ok(())
    }

    pub(super) fn tools_call(
        &mut self,
        client: &Client,
        method: &str,
        p: &Value,
    ) -> Result<Value, Error> {
        match method {
            "tool.list" => {
                let mut chats = self.chats.values();
                let leads = chats.any(|c| p["key"] == *c.record.key && c.record.more.orchestrator);
                let on = tools::tools()
                    .filter(|t| t.group.id != ORCHESTRATOR.id || leads)
                    .filter(|t| self.tools_on(t.group).unwrap_or(!t.group.off));
                let on = on.map(|t| {
                    json!({ "name": t.name, "description": t.about, "inputSchema": (t.input)(),
                            "annotations": { "readOnlyHint": t.reads } })
                });
                return Ok(json!({ "tools": on.collect::<Vec<_>>() }));
            }
            "tool.cancel" => {
                self.end_calls(|c| c.client == client.id && c.request == p["call"], "");
            }
            "tool.answer" => {
                let id = p["call"].as_u64().unwrap_or_default();
                let mine = self.tools.calls.get(&id);
                // One that comes too late has been answered already.
                if mine.is_some_and(|c| c.window == Some(client.id))
                    && let Some(call) = self.tools.calls.remove(&id)
                {
                    let result = match p["error"].as_str() {
                        Some(why) => Err(Error::new("failed", why)),
                        None => Ok(json!({ "content": p["content"] })),
                    };
                    self.finish(&call, result);
                }
            }
            "tools.offer" => {
                if p["groups"].is_null() {
                    self.tools_left(client.id);
                } else {
                    let groups = serde_json::from_value(p["groups"].clone())
                        .map_err(|_| Error::invalid("groups must be a list of names"))?;
                    self.tools.offers.insert(client.id, groups);
                }
            }
            "tools.permit" => self.permit(p)?,
            _ => {
                let (group, on) = (group(p)?, flag(p, "on")?);
                self.store.set_tools_on(group.id, on)?;
                if !on {
                    self.end_calls(
                        |c| c.tool.group.id == group.id,
                        "The user has switched these tools off in Skanda's settings.",
                    );
                }
                self.tools_changed();
            }
        }
        Ok(json!({}))
    }
}

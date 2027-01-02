//! A conversation with Claude Code in its structured form: what each line it
//! writes means, and what is kept of it for the windows.
//!
//! Nothing here touches a process, a file or a window. The text of a
//! conversation stays in memory: it must not get into an error or a log, so no
//! function here puts any of it into one.
//!
//! The form is that of `claude --print --input-format stream-json
//! --output-format stream-json`. Kinds that a later version adds become one
//! plain line.

use serde::Serialize;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, VecDeque};

/// Put behind `claude --resume …`. The pipes follow it.
pub const FLAGS: &str = "--print --input-format stream-json --output-format stream-json \
--include-partial-messages --verbose --permission-prompt-tool stdio";

/// A line longer than this is left out.
pub const LINE_LIMIT: usize = 16 << 20;
/// What is kept of one conversation. The oldest goes first.
const COUNT_LIMIT: usize = 4000;
const SIZE_LIMIT: usize = 16 << 20;
/// What is kept of one text, of what a tool was given, and of its result.
const TEXT_LIMIT: usize = 64 << 10;
const INPUT_LIMIT: usize = 8 << 10;
const RESULT_LIMIT: usize = 16 << 10;
/// What the user is asked to allow is shown in full as far as possible.
const ASK_LIMIT: usize = 256 << 10;
/// Requests that wait at the same time. More than these are refused.
const ASKS: usize = 32;
/// One answer to the window: this many, and not much more than this size.
const PART: usize = 200;
/// In a frame, letters that need an escape take up to six times their size.
const PART_SIZE: usize = 1 << 20;

/// `TalkItem` of PROTOCOL.md.
#[derive(Serialize, Clone, Default, Debug, PartialEq)]
pub struct Item {
    pub n: u64,
    pub kind: &'static str,
    pub text: String,
    /// Something in it was too long and has been cut.
    #[serde(skip_serializing_if = "is_false")]
    pub cut: bool,
    /// More of the text is still to come.
    #[serde(skip_serializing_if = "is_false")]
    pub open: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    /// One line about what the tool is to do.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    /// The id of the use of a tool, which its request has too.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub call: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub questions: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answers: Option<Value>,
    /// A helper of the agent asks, and not the agent itself.
    #[serde(skip_serializing_if = "is_false")]
    pub helper: bool,
    /// How often the same note came in a row, after the first time.
    #[serde(skip_serializing_if = "is_zero")]
    pub again: u32,
}

#[expect(clippy::trivially_copy_pass_by_ref, reason = "serde asks for this")]
fn is_false(value: &bool) -> bool {
    !value
}

#[expect(clippy::trivially_copy_pass_by_ref, reason = "serde asks for this")]
fn is_zero(value: &u32) -> bool {
    *value == 0
}

impl Item {
    fn weight(&self) -> usize {
        let parts = [
            &self.tool,
            &self.about,
            &self.input,
            &self.result,
            &self.request,
        ];
        let parts: usize = parts
            .iter()
            .filter_map(|p| p.as_ref().map(String::len))
            .sum();
        let json = |v: &Option<Value>| v.as_ref().map_or(0, |v| v.to_string().len());
        256 + self.text.len() + parts + json(&self.questions) + json(&self.answers)
    }
}

/// What the windows have to be told.
#[derive(Debug, PartialEq)]
pub enum Change {
    Item(Box<Item>),
    /// This was added to the end of a text.
    More(u64, String),
}

/// What a line means for the turn of the agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Turn {
    Works,
    Done,
    Failed,
    Stopped,
}

#[derive(Default, Debug)]
pub struct Heard {
    pub turn: Option<Turn>,
    /// To be written back at once.
    pub reply: Option<Value>,
}

/// Why an answer to a request is not taken.
#[derive(Debug, PartialEq, Eq)]
pub enum No {
    Unknown,
    Answered,
    Invalid(&'static str),
}

struct Ask {
    input: Value,
    n: u64,
    question: bool,
}

/// A text that is still being written, as the message and block it belongs to.
struct Part {
    message: String,
    block: u64,
    n: u64,
}

#[derive(Default)]
pub struct Book {
    items: VecDeque<Item>,
    last: u64,
    size: usize,
    /// Some of the beginning is not here.
    pub shortened: bool,
    /// What the windows do not know yet: a whole item, or a text from a place on.
    news: BTreeMap<u64, Option<usize>>,
    parts: Vec<Part>,
    /// The message that is being written.
    message: String,
    asks: BTreeMap<String, Ask>,
    /// The user has stopped the turn, which has not ended yet.
    stopping: bool,
    /// The agent has said something in this turn.
    spoke: bool,
}

/// At most `limit` bytes of a text, and whether that is less than all.
fn cut(text: &str, limit: usize) -> (String, bool) {
    if text.len() <= limit {
        return (text.to_owned(), false);
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    (text[..end].to_owned(), true)
}

/// One short line without control characters.
fn line(text: &str, limit: usize) -> String {
    let first = text.trim().lines().next().unwrap_or_default();
    let plain = first.chars().filter(|c| !c.is_control());
    plain.take(limit).collect()
}

/// What the tool is to do, as far as its input says so in a known field.
fn about(input: &Value) -> Option<String> {
    let fields = [
        "description",
        "command",
        "file_path",
        "notebook_path",
        "path",
        "pattern",
        "query",
        "url",
        "skill",
        "prompt",
    ];
    let mut said = fields.iter().filter_map(|f| input[*f].as_str());
    said.find(|s| !s.trim().is_empty()).map(|s| line(s, 200))
}

fn pretty(input: &Value) -> String {
    serde_json::to_string_pretty(input).unwrap_or_default()
}

/// The text of a tool's result, which is a string or a list of blocks.
fn result_text(content: &Value) -> String {
    if let Some(text) = content.as_str() {
        return text.to_owned();
    }
    let blocks = content.as_array().into_iter().flatten();
    let texts = blocks.map(|b| match b["text"].as_str() {
        Some(text) => text.to_owned(),
        None => format!("[{}]", line(b["type"].as_str().unwrap_or("data"), 40)),
    });
    texts.collect::<Vec<_>>().join("\n")
}

/// The questions of `AskUserQuestion`, with the fields the window shows.
fn questions(input: &Value) -> Option<Value> {
    let asked = input["questions"].as_array()?;
    let mut all = Vec::new();
    for q in asked {
        let options = q["options"].as_array().into_iter().flatten();
        let options: Vec<Value> = options
            .filter(|o| o["label"].is_string())
            .map(|o| json!({ "label": o["label"], "description": o["description"].as_str() }))
            .collect();
        all.push(json!({
            "question": q["question"].as_str()?, "header": q["header"].as_str(),
            "options": options, "many": q["multiSelect"] == true,
        }));
    }
    let all = Value::Array(all);
    (!asked.is_empty() && all.to_string().len() <= ASK_LIMIT).then_some(all)
}

/// A message of the user, as the agent takes it.
pub fn message(text: &str) -> Value {
    json!({
        "type": "user", "session_id": "", "parent_tool_use_id": null,
        "message": { "role": "user", "content": [{ "type": "text", "text": text }] },
    })
}

pub fn control(id: &str, subtype: &str) -> Value {
    json!({ "type": "control_request", "request_id": id, "request": { "subtype": subtype } })
}

fn response(request: &str, answer: Value) -> Value {
    json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": request, "response": answer },
    })
}

fn refusal(request: &str, words: &str) -> Value {
    response(request, json!({ "behavior": "deny", "message": words }))
}

/// Kinds of `system` messages that say nothing the user has to see here.
const QUIET: [&str; 26] = [
    "api_retry",
    "background_tasks_changed",
    "commands_changed",
    "control_request_progress",
    "elicitation_complete",
    "files_persisted",
    "hook_progress",
    "hook_response",
    "hook_started",
    "init",
    "memory_recall",
    "mirror_error",
    "notification",
    "plugin_install",
    "session_state_changed",
    "status",
    "task_notification",
    "task_progress",
    "task_started",
    "task_updated",
    "thinking_tokens",
    "worker_shutting_down",
    // Shown by the tool that was denied, or only in the conversation's file.
    "permission_denied",
    "stop_hook_summary",
    "turn_duration",
    "away_summary",
];

impl Book {
    fn push(&mut self, mut item: Item) -> u64 {
        self.last += 1;
        item.n = self.last;
        self.size += item.weight();
        self.news.insert(item.n, None);
        self.items.push_back(item);
        self.trim();
        self.last
    }

    /// Lets the oldest go, but never a request that waits for the user.
    fn trim(&mut self) {
        while self.items.len() > COUNT_LIMIT || self.size > SIZE_LIMIT {
            let waits = |i: &Item| i.state == Some("waiting");
            let Some(at) = self.items.iter().position(|i| !waits(i)) else {
                return;
            };
            // The newest stays, whatever its size.
            if at + 1 >= self.items.len() {
                return;
            }
            if let Some(old) = self.items.remove(at) {
                self.size -= old.weight();
                self.news.remove(&old.n);
                self.shortened = true;
            }
        }
    }

    /// Changes an item that is still there, and notes that it has changed.
    fn change(&mut self, n: u64, change: impl FnOnce(&mut Item)) {
        if let Ok(at) = self.items.binary_search_by_key(&n, |i| i.n) {
            let item = &mut self.items[at];
            self.size -= item.weight();
            change(item);
            self.size += item.weight();
            self.news.insert(n, None);
            self.trim();
        }
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    fn say(&mut self, kind: &'static str, text: &str) -> u64 {
        let (text, cut) = cut(text, TEXT_LIMIT);
        self.push(Item {
            kind,
            text,
            cut,
            ..Item::default()
        })
    }

    /// A plain line of Skanda itself. The same one again only counts.
    pub fn note(&mut self, text: &str) {
        let last = self
            .items
            .back()
            .filter(|i| i.kind == "note" && i.text == text);
        if let Some(n) = last.map(|i| i.n) {
            self.change(n, |i| i.again += 1);
        } else {
            self.say("note", text);
        }
    }

    fn unknown(&mut self, kind: &str) {
        let kind = line(kind, 60);
        self.note(&format!(
            "Claude Code sent something that Skanda does not know: {kind}"
        ));
    }

    /// The user's message has been sent.
    pub fn sent(&mut self, text: &str) {
        self.stopping = false;
        self.say("user", text);
    }

    /// Takes one line of the running agent.
    pub fn hear(&mut self, said: &Value) -> Heard {
        let mut heard = Heard::default();
        let kind = said["type"].as_str().unwrap_or_default();
        // What a helper does shows only in the tool that started it.
        let helper = said["parent_tool_use_id"].is_string();
        match kind {
            "assistant" | "stream_event" | "user" if helper => {}
            "assistant" => {
                self.assistant(&said["message"]);
                heard.turn = Some(Turn::Works);
            }
            "stream_event" => {
                self.partial(&said["event"]);
                heard.turn = Some(Turn::Works);
            }
            "user" => self.results(&said["message"]["content"]),
            "result" => heard.turn = Some(self.result(said)),
            "control_request" => heard.reply = self.asked(said),
            "control_cancel_request" => {
                let request = said["request_id"].as_str().unwrap_or_default();
                if let Some(ask) = self.asks.remove(request) {
                    self.change(ask.n, |i| i.state = Some("withdrawn"));
                }
            }
            "system" => self.system(said),
            "control_response" | "keep_alive" | "rate_limit_event" | "tool_progress"
            | "auth_status" | "tool_use_summary" | "prompt_suggestion" => {}
            _ => self.unknown(if kind.is_empty() { "no kind" } else { kind }),
        }
        heard
    }

    fn system(&mut self, said: &Value) {
        match said["subtype"].as_str().unwrap_or_default() {
            "compact_boundary" => self.note("The earlier part of the conversation was summarized."),
            "conversation_reset" => self.note("The conversation was started anew."),
            "local_command_output" | "informational" => {
                if let Some(text) = said["content"].as_str().filter(|t| !t.trim().is_empty()) {
                    self.spoke = true;
                    self.say("text", text);
                }
            }
            "session_writes_lost" => {
                self.note("Claude Code could not save a part of this conversation.");
            }
            kind if QUIET.contains(&kind) || kind.starts_with("model_refusal") => {}
            kind => self.unknown(kind),
        }
    }

    /// A whole message of the agent, or one block of it.
    fn assistant(&mut self, message: &Value) {
        let id = message["id"].as_str().unwrap_or_default();
        for block in message["content"].as_array().into_iter().flatten() {
            let kind = block["type"].as_str().unwrap_or_default();
            match kind {
                "text" => self.whole(id, "text", block["text"].as_str().unwrap_or_default()),
                "thinking" => {
                    let text = block["thinking"].as_str().unwrap_or_default();
                    self.whole(id, "thinking", text);
                }
                "tool_use" | "server_tool_use" | "mcp_tool_use" => {
                    self.spoke = true;
                    let (input, cut) = cut(&pretty(&block["input"]), INPUT_LIMIT);
                    self.push(Item {
                        kind: "tool",
                        cut,
                        state: Some("running"),
                        tool: Some(line(block["name"].as_str().unwrap_or("tool"), 200)),
                        about: about(&block["input"]),
                        input: Some(input),
                        call: block["id"].as_str().map(|id| line(id, 200)),
                        ..Item::default()
                    });
                }
                "redacted_thinking" => {}
                kind if kind.ends_with("_tool_result") => {}
                kind => self.unknown(kind),
            }
        }
    }

    /// A finished text. It takes the place of what was written of it so far.
    fn whole(&mut self, message: &str, kind: &'static str, text: &str) {
        let items = &self.items;
        let of_kind = |n: u64| {
            let at = items.binary_search_by_key(&n, |i| i.n);
            at.is_ok_and(|at| items[at].kind == kind)
        };
        let mut parts = self.parts.iter();
        let part = parts.position(|p| p.message == message && of_kind(p.n));
        if let Some(part) = part {
            let n = self.parts.remove(part).n;
            let (text, cut) = cut(text, TEXT_LIMIT);
            self.change(n, |i| (i.text, i.cut, i.open) = (text, cut, false));
        } else if !text.trim().is_empty() {
            self.say(kind, text);
        }
        self.spoke |= kind == "text";
    }

    /// A piece of a message that is still being written.
    fn partial(&mut self, event: &Value) {
        match event["type"].as_str().unwrap_or_default() {
            "message_start" => {
                let id = event["message"]["id"].as_str().unwrap_or_default();
                id.clone_into(&mut self.message);
            }
            "content_block_delta" => {
                let (kind, field) = match event["delta"]["type"].as_str() {
                    Some("text_delta") => ("text", "text"),
                    Some("thinking_delta") => ("thinking", "thinking"),
                    _ => return,
                };
                let text = event["delta"][field].as_str().unwrap_or_default();
                let block = event["index"].as_u64().unwrap_or_default();
                if !text.is_empty() {
                    self.add(kind, block, text);
                }
            }
            _ => {}
        }
    }

    fn add(&mut self, kind: &'static str, block: u64, text: &str) {
        let mut parts = self.parts.iter();
        let part = parts.find(|p| p.message == self.message && p.block == block);
        let Some(n) = part.map(|p| p.n) else {
            let n = self.say(kind, text);
            self.change(n, |i| i.open = true);
            let message = self.message.clone();
            self.parts.push(Part { message, block, n });
            return;
        };
        let Ok(at) = self.items.binary_search_by_key(&n, |i| i.n) else {
            return;
        };
        let item = &mut self.items[at];
        if item.cut {
            return;
        }
        let from = item.text.len();
        let (more, cut) = cut(text, TEXT_LIMIT - from);
        item.text.push_str(&more);
        item.cut = cut;
        self.size += more.len();
        // One that the windows do not know at all yet goes to them whole.
        let news = self.news.entry(n).or_insert(Some(from));
        if cut {
            *news = None;
        }
        self.trim();
    }

    /// The results of tools, which come as a message of the user.
    fn results(&mut self, content: &Value) {
        for block in content.as_array().into_iter().flatten() {
            let Some(call) = block["tool_use_id"].as_str() else {
                continue;
            };
            let mut items = self.items.iter().rev();
            let of_call = |i: &&Item| i.kind == "tool" && i.call.as_deref() == Some(call);
            let Some(n) = items.find(of_call).map(|i| i.n) else {
                continue;
            };
            let (result, cut) = cut(&result_text(&block["content"]), RESULT_LIMIT);
            let failed = block["is_error"] == true;
            self.change(n, |i| {
                i.state = Some(if failed { "failed" } else { "done" });
                i.result = Some(result);
                i.cut |= cut;
            });
        }
    }

    /// The end of a turn.
    fn result(&mut self, said: &Value) -> Turn {
        let spoke = std::mem::take(&mut self.spoke);
        self.close_parts();
        if std::mem::take(&mut self.stopping) {
            self.stop_tools();
            self.note("You stopped this turn.");
            return Turn::Stopped;
        }
        let text = said["result"].as_str().unwrap_or_default();
        // Another message waits, and its turn begins at once.
        let goes_on = said["queued_turn_count"].as_u64().is_some_and(|n| n > 0);
        if said["is_error"] != true {
            // What a command such as `/cost` says may come only here.
            if !spoke && !text.trim().is_empty() {
                self.say("text", text);
            }
            return if goes_on { Turn::Works } else { Turn::Done };
        }
        let why = match said["subtype"].as_str().unwrap_or_default() {
            "error_max_turns" => "This turn ended at the limit of steps.",
            "error_max_budget_usd" => "This turn ended at the limit of cost.",
            _ => "This turn ended with an error.",
        };
        let errors = said["errors"].as_array().into_iter().flatten();
        let errors: Vec<&str> = errors.filter_map(Value::as_str).collect();
        let errors = if spoke || !errors.is_empty() {
            errors.join("\n")
        } else {
            text.to_owned()
        };
        self.note(why);
        if !errors.trim().is_empty() {
            self.say("text", &errors);
        }
        Turn::Failed
    }

    /// The agent asks for something. Only a permission can be given here.
    fn asked(&mut self, said: &Value) -> Option<Value> {
        let id = said["request_id"].as_str()?;
        let request = &said["request"];
        let kind = request["subtype"].as_str().unwrap_or_default();
        if kind != "can_use_tool" {
            self.unknown(kind);
            return Some(json!({
                "type": "control_response",
                "response": { "subtype": "error", "request_id": id,
                              "error": "Skanda cannot do this." },
            }));
        }
        if id.len() > 200 || self.asks.contains_key(id) || self.asks.len() >= ASKS {
            return Some(refusal(id, "Skanda could not ask the user."));
        }
        let input = request["input"].clone();
        let tool = request["tool_name"].as_str().unwrap_or("tool");
        let question = tool == "AskUserQuestion";
        let said = request["description"].as_str();
        let (shown, cut) = cut(&pretty(&input), ASK_LIMIT);
        let n = self.push(Item {
            kind: "ask",
            cut,
            state: Some("waiting"),
            tool: Some(line(tool, 200)),
            about: about(&input).or_else(|| said.map(|s| line(s, 200))),
            questions: question.then(|| questions(&input)).flatten(),
            input: Some(shown),
            call: request["tool_use_id"].as_str().map(|id| line(id, 200)),
            request: Some(id.to_owned()),
            helper: request["agent_id"].is_string(),
            ..Item::default()
        });
        let ask = Ask { input, n, question };
        self.asks.insert(id.to_owned(), ask);
        None
    }

    /// Does something wait for the user?
    pub fn asks(&self) -> bool {
        !self.asks.is_empty()
    }

    /// The line that gives the user's answer to the agent. Each request takes one.
    pub fn answer(
        &mut self,
        request: &str,
        allow: bool,
        words: Option<&str>,
        answers: Option<&Map<String, Value>>,
    ) -> Result<Value, No> {
        let Some(ask) = self.asks.get(request) else {
            let known = |i: &Item| i.request.as_deref() == Some(request);
            let answered = self.items.iter().any(known);
            return Err(if answered { No::Answered } else { No::Unknown });
        };
        let words = words.map(str::trim).filter(|w| !w.is_empty());
        let line = if !allow {
            refusal(request, words.unwrap_or("The user refused this."))
        } else if ask.question {
            let asked = ask.input["questions"].as_array();
            let asks = |text: &String| {
                let mut asked = asked.into_iter().flatten();
                asked.any(|q| q["question"] == text.as_str())
            };
            let fine = |v: &Value| {
                let list = v.as_array();
                v.is_string() || list.is_some_and(|l| l.iter().all(Value::is_string))
            };
            let given = answers.cloned().unwrap_or_default();
            if !given.iter().all(|(text, v)| asks(text) && fine(v)) {
                return Err(No::Invalid("answers must name questions of this request"));
            }
            if given.is_empty() && words.is_none() {
                return Err(No::Invalid("a question needs an answer"));
            }
            let mut input = ask.input.clone();
            input["answers"] = Value::Object(given);
            if let Some(words) = words {
                input["response"] = words.into();
            }
            response(
                request,
                json!({ "behavior": "allow", "updatedInput": input }),
            )
        } else if answers.is_some() || words.is_some() {
            return Err(No::Invalid("only a question takes an answer in words"));
        } else {
            response(
                request,
                json!({ "behavior": "allow", "updatedInput": ask.input }),
            )
        };
        let n = ask.n;
        self.asks.remove(request);
        let (words, answers) = (words.unwrap_or_default().to_owned(), answers.cloned());
        self.change(n, |i| {
            i.state = Some(if allow { "allowed" } else { "refused" });
            i.text = words;
            i.answers = answers.map(Value::Object);
        });
        Ok(line)
    }

    /// Refuses all that waits, and gives the lines that say so.
    fn refuse_all(&mut self) -> Vec<Value> {
        let asks = std::mem::take(&mut self.asks);
        let refused = asks.into_iter().map(|(request, ask)| {
            self.change(ask.n, |i| i.state = Some("refused"));
            refusal(&request, "The user stopped this turn.")
        });
        refused.collect()
    }

    /// The user stops the turn: the lines to write for that.
    pub fn stop(&mut self, id: &str) -> Vec<Value> {
        self.stopping = true;
        // First, so that a refused step does not lead to a next one.
        let mut lines = vec![control(id, "interrupt")];
        lines.extend(self.refuse_all());
        lines
    }

    fn close_parts(&mut self) {
        for part in std::mem::take(&mut self.parts) {
            self.change(part.n, |i| i.open = false);
        }
    }

    fn stop_tools(&mut self) {
        let items = self.items.iter().filter(|i| i.state == Some("running"));
        for n in items.map(|i| i.n).collect::<Vec<_>>() {
            self.change(n, |i| i.state = Some("stopped"));
        }
    }

    /// The agent has gone: nothing goes on, and nothing can be allowed any more.
    pub fn over(&mut self) {
        self.close_parts();
        self.stop_tools();
        self.refuse_all();
        (self.stopping, self.spoke) = (false, false);
    }

    /// Takes one line of the file in which Claude Code keeps a conversation.
    /// Its form is not documented: what is not known there says nothing.
    pub fn recall(&mut self, kept: &Value) {
        if kept["isSidechain"] == true || kept["isMeta"] == true || kept["isCompactSummary"] == true
        {
            return;
        }
        let message = &kept["message"];
        match kept["type"].as_str().unwrap_or_default() {
            "assistant" => self.assistant(message),
            "user" => {
                let content = &message["content"];
                self.results(content);
                let blocks = content.as_array().into_iter().flatten();
                let texts = blocks.filter_map(|b| b["text"].as_str());
                for text in content.as_str().into_iter().chain(texts) {
                    self.recall_user(text);
                }
            }
            "system" if kept["subtype"] == "compact_boundary" => self.system(kept),
            _ => {}
        }
    }

    fn recall_user(&mut self, text: &str) {
        let inside = |name: &str| {
            let rest = text.split_once(&format!("<{name}>"))?.1;
            Some(rest.split_once(&format!("</{name}>"))?.0)
        };
        if text.starts_with("[Request interrupted by user") {
            self.note("You stopped this turn.");
        } else if text.starts_with("<command-") {
            // `/model` and the like, kept with marks around the parts.
            if let Some(name) = inside("command-name") {
                let args = inside("command-args").unwrap_or_default();
                self.say("user", format!("{name} {args}").trim_end());
            }
        } else if let Some(command) = inside("bash-input").filter(|_| text.starts_with("<bash-")) {
            self.say("user", &format!("! {command}"));
        } else if !text.trim().is_empty()
            && ![
                "<local-command-",
                "<task-notification",
                "<system-reminder",
                "<bash-",
            ]
            .iter()
            .any(|mark| text.starts_with(mark))
        {
            self.say("user", text);
        }
    }

    /// Takes what the windows do not know yet.
    pub fn news(&mut self) -> Vec<Change> {
        let news = std::mem::take(&mut self.news).into_iter();
        let change = |(n, from): (u64, Option<usize>)| {
            let at = self.items.binary_search_by_key(&n, |i| i.n).ok()?;
            let item = &self.items[at];
            Some(match from.and_then(|from| item.text.get(from..)) {
                Some(more) => Change::More(n, more.to_owned()),
                None => Change::Item(Box::new(item.clone())),
            })
        };
        news.filter_map(change).collect()
    }

    /// The last part before an item, or of all, and whether there is more.
    pub fn part(&self, before: Option<u64>) -> (Vec<&Item>, bool) {
        let end = before.map_or(self.items.len(), |n| {
            self.items.partition_point(|i| i.n < n)
        });
        let (mut start, mut size) = (end, 0);
        while start > 0 && end - start < PART {
            size += self.items[start - 1].weight();
            if size > PART_SIZE && start < end {
                break;
            }
            start -= 1;
        }
        (self.items.range(start..end).collect(), start > 0)
    }
}

/// Cuts a stream into lines. One that is too long is left out, and its bytes
/// are never held.
#[derive(Default)]
pub struct Lines {
    held: Vec<u8>,
    skips: bool,
}

pub enum Line {
    Said(Value),
    TooLong,
}

impl Lines {
    /// Takes bytes and gives the lines that end in them. What is not JSON is no line.
    pub fn take(&mut self, mut bytes: &[u8]) -> Vec<Line> {
        let mut out = Vec::new();
        while let Some(end) = bytes.iter().position(|&c| c == b'\n') {
            self.hold(&bytes[..end]);
            bytes = &bytes[end + 1..];
            let held = std::mem::take(&mut self.held);
            if std::mem::take(&mut self.skips) {
                out.push(Line::TooLong);
            } else if let Ok(said @ Value::Object(_)) = serde_json::from_slice(&held) {
                out.push(Line::Said(said));
            }
        }
        self.hold(bytes);
        out
    }

    fn hold(&mut self, bytes: &[u8]) {
        if self.skips || self.held.len() + bytes.len() > LINE_LIMIT {
            self.skips = true;
            self.held = Vec::new();
        } else {
            self.held.extend_from_slice(bytes);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn delta(text: &str) -> Value {
        json!({ "type": "stream_event", "parent_tool_use_id": null, "event": {
            "type": "content_block_delta", "index": 0,
            "delta": { "type": "text_delta", "text": text } } })
    }

    fn start(id: &str) -> Value {
        json!({ "type": "stream_event", "parent_tool_use_id": null,
                "event": { "type": "message_start", "message": { "id": id } } })
    }

    fn says(id: &str, blocks: Value) -> Value {
        json!({ "type": "assistant", "parent_tool_use_id": null,
                "message": { "id": id, "content": blocks } })
    }

    fn wants(id: &str, tool: &str, input: Value) -> Value {
        json!({ "type": "control_request", "request_id": id, "request": {
            "subtype": "can_use_tool", "tool_name": tool, "input": input, "tool_use_id": "t1" } })
    }

    fn shown(book: &Book) -> Vec<(&'static str, String)> {
        let items = book.items.iter();
        items.map(|i| (i.kind, i.text.clone())).collect()
    }

    #[test]
    fn a_text_grows_and_is_then_settled_once() {
        let mut book = Book::default();
        book.hear(&start("m1"));
        book.hear(&delta("Hel"));
        let news = book.news();
        assert!(matches!(&news[..], [Change::Item(i)] if i.text == "Hel" && i.open));
        book.hear(&delta("lo "));
        book.hear(&delta("you"));
        assert_eq!(book.news(), [Change::More(1, "lo you".into())]);
        let heard = book.hear(&says(
            "m1",
            json!([{ "type": "text", "text": "Hello you" }]),
        ));
        assert_eq!(heard.turn, Some(Turn::Works));
        assert_eq!(shown(&book), [("text", "Hello you".into())]);
        assert!(matches!(&book.news()[..], [Change::Item(i)] if !i.open));
        let end = json!({ "type": "result", "is_error": false, "result": "Hello you" });
        assert_eq!(book.hear(&end).turn, Some(Turn::Done));
        // The result repeats the last text, and alone when there was none.
        assert_eq!(shown(&book).len(), 1);
        book.hear(&end);
        assert_eq!(shown(&book).len(), 2);
    }

    #[test]
    fn a_tool_runs_and_a_helper_stays_out_of_sight() {
        let mut book = Book::default();
        book.hear(&says(
            "m1",
            json!([{ "type": "tool_use", "id": "t1", "name": "Bash",
            "input": { "command": "ls\nrm" } }]),
        ));
        assert_eq!(book.items[0].about.as_deref(), Some("ls"));
        assert_eq!(book.items[0].state, Some("running"));
        let mut inner = says("m2", json!([{ "type": "text", "text": "inner" }]));
        inner["parent_tool_use_id"] = "t1".into();
        assert!(book.hear(&inner).turn.is_none());
        let long = "x".repeat(RESULT_LIMIT + 9);
        book.hear(&json!({ "type": "user", "message": { "content": [
            { "type": "tool_result", "tool_use_id": "t1", "content": [{ "type": "text", "text": long }] }] } }));
        assert_eq!(book.items.len(), 1);
        assert_eq!(book.items[0].state, Some("done"));
        assert_eq!(book.items[0].result.as_ref().unwrap().len(), RESULT_LIMIT);
        assert!(book.items[0].cut);
    }

    #[test]
    fn a_request_is_answered_once_and_passes_its_input_on_unchanged() {
        let mut book = Book::default();
        let input = json!({ "command": "a".repeat(ASK_LIMIT + 1), "x": [1, null] });
        assert!(
            book.hear(&wants("r1", "Bash", input.clone()))
                .reply
                .is_none()
        );
        assert!(book.asks() && book.items[0].cut);
        let words = book.answer("r1", true, Some("but"), None);
        assert!(matches!(words, Err(No::Invalid(_))));
        let line = book.answer("r1", true, None, None).unwrap();
        assert_eq!(line["response"]["request_id"], "r1");
        let given = json!({ "behavior": "allow", "updatedInput": input });
        assert_eq!(line["response"]["response"], given);
        assert_eq!(book.answer("r1", false, None, None), Err(No::Answered));
        assert_eq!(book.answer("r9", true, None, None), Err(No::Unknown));
        book.hear(&wants("r2", "Bash", json!({})));
        let line = book.answer("r2", false, Some("Use ls"), None).unwrap();
        let given = json!({ "behavior": "deny", "message": "Use ls" });
        assert_eq!(line["response"]["response"], given);
        book.hear(&wants("r3", "Bash", json!({})));
        book.hear(&json!({ "type": "control_cancel_request", "request_id": "r3" }));
        assert_eq!(book.answer("r3", true, None, None), Err(No::Answered));
        book.hear(&wants("r4", "Bash", json!({})));
        book.over();
        assert_eq!(book.items.back().unwrap().state, Some("refused"));
        assert!(!book.asks());
    }

    #[test]
    fn a_question_takes_answers_to_what_it_asked() {
        let mut book = Book::default();
        let input = json!({ "questions": [{ "question": "Which?", "header": "Way",
            "options": [{ "label": "A", "description": "a" }, { "label": "B" }], "multiSelect": true }] });
        book.hear(&wants("r1", "AskUserQuestion", input.clone()));
        assert_eq!(book.items[0].questions.as_ref().unwrap()[0]["many"], true);
        let given = |v: Value| v.as_object().cloned();
        let no = book.answer("r1", true, None, given(json!({ "Other?": "A" })).as_ref());
        assert!(matches!(no, Err(No::Invalid(_))));
        assert!(matches!(
            book.answer("r1", true, None, None),
            Err(No::Invalid(_))
        ));
        let answers = given(json!({ "Which?": ["A", "B"] }));
        let line = book.answer("r1", true, None, answers.as_ref()).unwrap();
        let back = &line["response"]["response"]["updatedInput"];
        assert_eq!(back["questions"], input["questions"]);
        assert_eq!(back["answers"]["Which?"], json!(["A", "B"]));
    }

    #[test]
    fn a_stopped_turn_refuses_what_waits() {
        let mut book = Book::default();
        book.hear(&wants("r1", "Bash", json!({})));
        let lines = book.stop("s1");
        assert_eq!(lines[0]["request"]["subtype"], "interrupt");
        assert_eq!(lines[1]["response"]["response"]["behavior"], "deny");
        let end =
            json!({ "type": "result", "is_error": true, "subtype": "error_during_execution" });
        assert_eq!(book.hear(&end).turn, Some(Turn::Stopped));
        assert_eq!(book.hear(&end).turn, Some(Turn::Failed));
    }

    #[test]
    fn unknown_kinds_are_one_line_each_and_end_nothing() {
        let mut book = Book::default();
        for _ in 0..3 {
            book.hear(&json!({ "type": "moon\u{1b}[2J", "text": "hush" }));
        }
        book.hear(&json!({ "type": "system", "subtype": "tide" }));
        book.hear(&json!({ "no": "type" }));
        let asks = json!({ "type": "control_request", "request_id": "q", "request": { "subtype": "dance" } });
        let reply = book.hear(&asks).reply.unwrap();
        assert_eq!(reply["response"]["subtype"], "error");
        assert_eq!(book.items.len(), 4);
        assert_eq!(book.items[0].again, 2);
        assert!(book.items[0].text.ends_with("moon[2J"));
        assert!(!format!("{:?}", book.items).contains("hush"));
    }

    #[test]
    fn lines_are_cut_apart_and_bad_ones_left_out() {
        let mut lines = Lines::default();
        assert!(lines.take(b"{\"type\":").is_empty());
        let got = lines.take(b"\"a\"}\nnot json\n[1]\n{\"type\":\"b\"}\n");
        assert_eq!(got.len(), 2);
        for _ in 0..=LINE_LIMIT >> 20 {
            assert!(lines.take(&vec![b'x'; 1 << 20]).is_empty());
            assert!(lines.held.len() <= LINE_LIMIT);
        }
        let got = lines.take(b"end\n{}\n");
        assert!(matches!(got[..], [Line::TooLong, Line::Said(_)]));
    }

    #[test]
    fn the_oldest_go_first_but_never_a_waiting_request() {
        let mut book = Book::default();
        book.hear(&wants("r1", "Bash", json!({})));
        for _ in 0..COUNT_LIMIT + 10 {
            book.sent("x");
        }
        assert_eq!(book.items.len(), COUNT_LIMIT);
        assert!(book.shortened && book.items[0].request.is_some());
        for _ in 0..400 {
            book.sent(&"é".repeat(TEXT_LIMIT));
        }
        assert!(book.size <= SIZE_LIMIT && book.items.len() < 400);
        let counted: usize = book.items.iter().map(Item::weight).sum();
        assert_eq!(counted, book.size);

        let (part, more) = book.part(None);
        assert!(more && part.len() < PART);
        let (older, _) = book.part(Some(part[0].n));
        assert_eq!(older.last().unwrap().n + 1, part[0].n);
    }

    #[test]
    fn a_kept_conversation_is_read_back() {
        let mut book = Book::default();
        let user = |text: &str| json!({ "type": "user", "message": { "content": text } });
        book.recall(&user("Fix it"));
        book.recall(&user(
            "<command-name>/model</command-name><command-args>x</command-args>",
        ));
        book.recall(&user("<local-command-stdout>set</local-command-stdout>"));
        book.recall(&json!({ "type": "user", "isMeta": true, "message": { "content": "meta" } }));
        book.recall(&json!({ "type": "attachment" }));
        let two =
            json!([{ "type": "text", "text": "One" }, { "type": "thinking", "thinking": "" }]);
        book.recall(&says("m1", two));
        book.recall(&says("m1", json!([{ "type": "text", "text": "Two" }])));
        let all = ["Fix it", "/model x", "One", "Two"];
        let kept: Vec<String> = shown(&book).into_iter().map(|(_, text)| text).collect();
        assert_eq!(kept, all);
    }
}

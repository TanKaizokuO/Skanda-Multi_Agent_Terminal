# Protocol, version 1

Transport: Unix domain socket (Linux, macOS), named pipe (Windows). Socket in a user-only (0700) runtime folder.

## Frames
`u32 LE length` (bytes after this field) + `u8 kind` + body. Maximum frame 8 MiB; a larger or malformed frame closes that connection only.

| kind | direction | body |
|---|---|---|
| 0 | both | UTF-8 JSON |
| 1 | core to window | `u32 LE chat` + raw terminal output |
| 2 | window to core | `u32 LE chat` + raw input bytes |

JSON is a request `{id, method, params}`, a response `{id, result}` or `{id, error:{code, message}}`, or an event `{event, data}`.

## Types
```ts
type Chat = { id: number; order: number /* place in the list; the id until moved */; key: string /* stable uuid */; title: string; titleSet: boolean;
  folder: string /* where it is listed */; cwd: string; agent: string | null;
  status: 'shell' | 'working' | 'needs_you' | 'idle' | 'finished' | 'exited';
  untouched: boolean; copy: null | { folder: string; filesChanged: number; ready: boolean };
  load: number | null /* percent of the whole processor, while heavy and steady */; createdAt: number; lastUsedAt: number;
  orchestrator: boolean; parent: string | null /* for a worker, the `key` of its Orchestrator, which may be closed */
  accounts: Record<string, string> /* agent to account at its next start here; without an entry, the one for new chats */
  account: string | null /* the one its agent was started with */; limited: boolean /* a limit has stopped its agent */;
  view: 'terminal' | 'talk' /* see Talks */ }
type Account = { id: string; agent: 'claude' | 'codex'; name: string; folder: string }
type Accounts = { list: Account[]; chosen: { claude: string; codex: string } /* for new chats */; switch: boolean }
type HistoryItem = { key: string; title: string; folder: string; agent: string | null; closedAt: number; outside: boolean }
type Join = { path: string; into: string } /* `path` is shown as part of `into`; never more than one deep */
type Quick = { id: number; name: string; text: string /* line breaks and tabs, no other control characters */;
  folder: string | null /* null: every folder */; run: boolean /* Enter may follow the text */ }
type Awake = { mode: 'never' | 'working' | 'always'; problem: string | null /* why it could not be done */ }
type Pull = { folder: string /* where `gh` was run */; number: number; title: string; url: string; branch: string;
  state: 'open' | 'draft' | 'merged' | 'closed'; review: 'approved' | 'changes_requested' | 'review_required' | null;
  checks: { name: string /* "workflow / job" */; state: 'passed' | 'failed' | 'running' | 'skipped' }[] }
type State = { mainFolder: string | null; pinned: string[]; joined: Join[]; chats: Chat[]; home: string; awake: Awake; tools: Tools; accounts: Accounts }
type Tools = { groups: { id: string; name: string; about: string; on: boolean
                       problem: string | null /* why this computer cannot have it */
                       minutes: number | null /* an "allow" ends after them */ }[]
  asks: { chat: number; group: string }[] /* wait for the user */
  answers: { chat: number; group: string; allow: boolean }[]
  control: { chat: number; until: number; stopKey: string | null } | null /* the chat that controls the desktop */
  stopLine: string | null /* for the user's own Sway configuration */ }
type Action = { at: number; tool: string; done: boolean; window: string | null; x: number | null; y: number | null
  characters: number | null /* how many were typed */; keys: string | null }
```
Paths are absolute. Times are Unix milliseconds. An account is named by its `id`, and the normal one by an empty string.

## Requests
| method | params | result |
|---|---|---|
| `hello` | `{protocol: 1, events?}` | `{protocol, version}`; must be first. With `events: false` no events are sent to this client |
| `state.get` | | `State` |
| `settings.setMainFolder` | `{path}` | `State` |
| `settings.setAwake` | `{mode}` | `{awake}`; also tries again after a `problem` |
| `chat.create` | `{folder?, cols, rows}` | `Chat`; default is the main folder, always a new shell |
| `folder.open` | `{path, cols, rows}` | `Chat`; reuses an untouched shell there |
| `chat.attach` | `{chat, cols, rows}` | `{chat}`, then one kind 1 frame with the replay, which never holds an OSC 52 and never begins inside an OSC or DCS string, then live output |
| `chat.detach` | `{chat}` | |
| `chat.seen` | `{chat}` | ; the user looks at it: `finished` becomes `idle` |
| `chat.resize` | `{chat, cols, rows}` | |
| `chat.rename` | `{chat, title}` | `Chat` |
| `chat.reorder` | `{chats}` | ; these chats, in this order, share out the places they had |
| `chat.close` | `{chat, force?, workers?}` | refuses with `busy` when something runs in it, or it has workers, and `force` is not true. Its workers go on, or with `workers: "stop"` stop too |
| `orchestrator.start` | `{folder, cols, rows}` | `Chat`; `refused` while the tool group `orchestrator` is off, or in a shell that reports no prompts |
| `workers.stop` | `{chat}` | ; ends all workers of this Orchestrator. Those with changes stay as `exited`, the others go into the history |
| `folder.pin` / `folder.unpin` | `{path}` | `{pinned}` |
| `folder.reorder` | `{pinned}` | `{pinned}` |
| `folder.join` | `{path, into}` | `{joined}`; what was in `path` moves along. A chat's `folder` stays the real one |
| `folder.split` | `{path}` | `{joined}` |
| `history.list` | `{folder, query?, limit?}` | `HistoryItem[]`, newest first, from every folder that is one with `folder`. An item found only by a command that ran in it carries that `command` |
| `history.open` | `{key, cols, rows}` | `Chat` |
| `copy.keep` | `{chat, mark?}` | `Chat`; `conflict` with one file per line, and nothing changed, when both sides changed the same lines and `mark` is not true |
| `copy.discard` | `{chat}` | `Chat` |
| `tools.offer` | `{groups: string[] \| null}` | ; this window can ask the user about tools, and carries out those groups itself. `null` takes that back |
| `tools.permit` | `{chat, group, answer}` | ; `allow` or `never` is kept for the chat, `ask` refuses what waits now and asks the next time |
| `tools.switch` | `{group, on}` | ; for all chats |
| `control.stop` | `{}` | ; ends the control of the desktop, whoever has it. That chat is then refused until `tools.permit` says `ask` |
| `control.actions` | `{chat}` | `{actions: Action[]}`, the last 200, oldest first |
| `tool.answer` | `{call, content}` or `{call, error}` | ; the window's answer to the event `tool.call` |
| `quick.list` | `{folder?}` | `Quick[]` in the user's order; with `folder`, those offered there: saved for every folder, or for one that contains it (folders put together count as one) |
| `quick.save` | `{id?, name, text, folder?, run}` | `Quick`; without `id` a new one, last. Line breaks are kept as LF, blank space at the end is dropped |
| `quick.remove` | `{id}` | |
| `quick.reorder` | `{ids}` | ; these entries, in this order, share out the places they had |
| `quick.run` | `{id, chat}` or `{id, folder, cols, rows}` | `Chat`; see below |
| `pull.get` | `{chat, stopped?}` | `{pull: Pull \| null}`; of the chat's folder, see below |
| `pull.failures` | `{chat}` | `{number, text: string \| null, notes: string[]}`: what there is to hand to an agent about the failed checks; `not_found` without a pull request or a failed check |
| `pull.send` | `{chat, text}` | ; puts `text` to the agent of the chat and sends it; `no_agent` without one, `busy` while it asks something |
| `files.list` | `{root, path, known?}` | `{version, entries: {name, dir, ignored}[], more}`, folders first; see below |
| `files.read` | `{root, path, known?}` | `{version, text}` |
| `files.read` | `{root, path, known?, offset, length}` | `{version, size, data}`: a piece of any file, as base64; see below |
| `files.where` | `{root, path}` | `{path}`: where the file really is, with its links followed |
| `files.write` | `{root, path, text, version}` | `{version}`; `changed` when the file is not at `version` any more. `version: null` makes a file that is not there |
| `account.add` | `{agent, name}` | `Account`; makes its folder, which only the user can read |
| `account.rename` | `{id, name}` | |
| `account.remove` | `{id}` | ; takes it off the list and deletes nothing |
| `account.choose` | `{agent, account}` | ; for new chats |
| `account.switch` | `{on}` | ; whether a chat changes its account by itself after a limit |
| `account.open` | `{id, cols, rows}` | `Chat`; a new one in the main folder that starts the agent with this account, to sign in |
| `chat.setAccount` | `{chat, agent, account, resume?}` | `{chat: Chat, ended: boolean}`; see Accounts |
| `chat.setView` | `{chat, view}` | `Chat`; goes on with the same conversation in the other view, see Talks |
| `talk.attach` | `{chat}` | `TalkState & TalkPart`: the last items. From then on this window gets the events of the talk |
| `talk.detach` | `{chat}` | |
| `talk.older` | `{chat, before}` | `TalkPart`: the items before the one with this `n` |
| `talk.send` | `{chat, text}` | ; a message of the user, at most 256 KiB |
| `talk.answer` | `{chat, request, allow, words?, answers?}` | ; the user's answer to one request |
| `talk.interrupt` | `{chat}` | ; stops the turn, and the talk stays open |
| `core.shutdown` | `{force}` | refuses with `busy` when agents work and `force` is false. Used chats stay open for the next start |

## Files
`root` must be a folder that the app shows (pinned, that of an open chat, or a chat's separate copy) or be inside one, and `path` must be `root` or inside it. Both are judged with their links resolved, so a link that leads out is `refused`, as is anything that is neither a file nor a folder.

A `version` changes when the file or folder does. A request with `known` set to the current version is answered with `{version}` alone, so that a window can ask again and again to see what changed.

`files.list` reads one level, at most 2,000 entries, folders first (`more` counts the others), and asks Git which it ignores. `files.read` and `files.write` carry text only: a file with a NUL or with bytes that are not UTF-8 is `binary`, and one over 5 MiB is `too_large`. A write goes through a new file that takes the old one's place and its permissions; a read-only file is refused. Errors: `refused`, `not_found`, `too_large`, `binary`, `changed`, `failed`, `invalid_params`.

With `offset` and `length`, which go together, `files.read` gives bytes of any file up to 100 MiB, at most 1 MiB at once so that the output of terminals is not held up. `size` is that of the whole file, and `data` is empty past its end. Pieces belong together only when they have the same `version`; when it changes, the window starts again.

A core from before these methods answers `unknown_method`, and the window says that the core has to start again.

## Saved commands and prompts
`quick.run` lives in the core because only the core knows whether a shell is at its prompt, whether an agent asks something and whether pastes are marked. With `chat` it puts the text there now. With `folder` it opens a new chat there (in the entry's own folder when `folder` is not inside it) and waits for the first prompt.

The text is written as a bracketed paste when the program asked for that. Enter follows, a moment later and on its own, only when `run` is true and either an agent is in front whose status is not `needs_you`, or a shell that reports its prompts is at one. Text of several lines that would not be marked as a paste is refused with `unmarked`, unless it may run at once at a prompt. A new chat cannot refuse any more by then, so it sends `quick.held` and types nothing; a shell that reports no prompts is refused before the chat is made.

A core from before these methods answers `unknown_method`, and the window then offers no entries.

## Pull requests
The core runs the user's own `gh` (`pr view`, `pr checks`, and for `pull.failures` `run view --log-failed`) without holding up other requests, with no prompt and a time limit. `pull` is null whenever `gh` gives nothing: not installed, signed out, no pull request, no network. The folder is the one the chat is listed under (the main folder's chats: their current one), and the real folder for a chat in a separate copy.

GitHub is asked at most once a minute for a folder, whatever the number of chats and windows; other calls get the last answer. `stopped: true`, which the window sends when the chat's agent stops, is answered with a fresh look even within that minute, once a minute. The window sends `pull.get` for the chat on screen only, and not while it is hidden.

`text` of `pull.failures` is the last 200 lines of the failed logs, without escape codes, control characters or characters that do not show. It is null when no log could be had, and `notes` say why. `pull.send` takes what the window has shown the user and writes it as `quick.run` writes an entry set to run.

A core from before these methods answers `unknown_method`, and the window then shows no pull request.

## Agents
The shell integration starts Claude Code with `--settings <data folder>/shell/claude.json` and `--mcp-config=<data folder>/shell/tools.json` (see Tools). Its hooks run `core --hook`, which passes on the event, the session id, the folder, the tool's name and how a session started (`source`), never what was typed, nor what was answered, except by a worker (see Orchestrator):

| method | params | result |
|---|---|---|
| `agent.report` | `{key, event, session, cwd, tool, helper, source, transcript, limit?, answer?}` | |
| `agent.place` | `{key, agent, cwd, old}` | `{folder?}`: where an agent that is about to start has to run, when not here |
| `agent.account` | `{key, agent, aside}` | `{variable, folder}`, or `{}` for the normal account. With `aside`, as for `codex login`, it settles nothing for the chat |

`core --place` asks for the second one before any known agent starts, and then for `agent.account` (see Accounts). The core then makes a separate copy if another agent is in the same repository.

`copy.ready` is true when files have changed and the agent is not at work. While the agent stays, Keep and Discard leave it its copy; after it has left they delete it.

`status` of an agent that sends no reports follows its output: steady output after Enter is `working`, 4 s of silence after that `finished`, and a terminal notification that asks something `needs_you`.

`load` counts everything started in the chat, also programs that run on after whoever started them has ended. It is set after 30 s above 25%, in steps of 5, looked at every 5 s, and `null` again after two looks below. Linux only; elsewhere it is always `null`.

`awake.mode` is when the core keeps the computer from sleeping, also with no window. `working` holds while the `status` of any chat is `working`; `needs_you` does not count. Linux runs `systemd-inhibit --what=idle:sleep`, macOS `caffeinate -i`, Windows `SetThreadExecutionState`; the lock ends with the core, also one that is killed. When it cannot be taken or is lost, `awake.problem` says why and nothing tries again until `settings.setAwake`. A core older than `awake` sends none.

`history.open` of a chat with an `agent` types the command that brings its conversation back. At its start the core opens every used chat of the last run again, and does the same for agents that were running.

### Accounts
`core --place` prints the folder to run in on the first line, and `VARIABLE=folder` on the second when the chat has an account. The shell integration sets that variable for the agent alone. A core that does not know `agent.account` gives no second line, and the agent starts as ever. The core opens nothing in the folder of an account, except that it reads the conversation of a chat that is shown as a talk.

`transcript` is where Claude Code keeps the conversation, which also tells the account it is in. `limit` comes with the event `StopFailure` and its error `rate_limit`: `certain` when the message begins as Claude Code words a limit of the user ("You've hit your …"), `possible` for the rest, and missing when it says that it is not the user's limit. Both set `limited`, which the next message clears. Only `certain` changes an account by itself, 1 s later, and never while the user has typed something.

`chat.setAccount` counts from the next start. With `resume`, Claude Code only, it ends the agent and types `claude --resume <transcript> --fork-session` once the prompt is back: a conversation that goes on in the new account and leaves the old one's as it was. `ended` is false on Windows, where the user has to leave the agent; the rest is the same. Errors: `busy` while it works, `no_agent` for another agent, `no_conversation` before the first message, `refused` in a shell without the integration.

### Talks
A chat with Claude Code can be shown as a talk in place of its terminal: `view` is `talk`. A chat from a core without `view` is a `terminal`, and a core from before these methods answers `unknown_method`; the window then offers no talk.

```ts
type TalkState = { state: 'starting' | 'open' | 'ended'; why: string | null /* for the user, when it has ended */ }
type TalkPart = { items: TalkItem[] /* oldest first */; more: boolean /* ask `talk.older` */; shortened: boolean /* the beginning is not held any more */ }
type TalkItem = { n: number /* grows, and stays the same for an item */; kind: 'user' | 'text' | 'thinking' | 'tool' | 'ask' | 'note'; text: string;
  cut?: true /* something in it was too long */; open?: true /* more text is to come */; again?: number /* how often the same note came again */;
  state?: 'running' | 'done' | 'failed' | 'stopped' /* tool */ | 'waiting' | 'allowed' | 'refused' | 'withdrawn' /* ask */;
  tool?: string; about?: string /* one line */; input?: string /* JSON with line breaks */; result?: string; call?: string /* the same for a tool and the request about it */;
  request?: string; questions?: { question: string; header: string | null; options: { label: string; description: string | null }[]; many: boolean }[];
  answers?: Record<string, string | string[]>; helper?: true /* a helper of the agent asks */ }
```
A field that is not listed for an item is left out. `text` holds what the user or the agent said (Markdown), for a `note` a line of Skanda, and for an `ask` the words that went with the answer. All of it comes from a program: it is data, can hold anything, and must never be shown as HTML.

**How it runs.** The core types a fixed line at the prompt of the chat's own shell, as it does to bring a conversation back: `claude --resume <id> --print --input-format stream-json --output-format stream-json --include-partial-messages --verbose --permission-prompt-tool stdio`, with two named pipes as its input and output. They are in `<data folder>/talks`, which only the user can open, and go when the agent does. So the account, the separate copy, the hooks and the tools are those of any start, and the line holds nothing the user wrote. What goes wrong at the start stands in the terminal, which can still be attached; input to it is dropped while there is a talk.

**Change of view.** `chat.setView` ends Claude Code and starts it in the other view once the prompt is back, so the two never run at the same time. An agent that stays is hung up after 3 s and killed 7 s later. The `Chat` of the answer has the new `view` already, and a talk is `starting` until it is `open`. With `view: "talk"` a talk that has ended is continued. Errors, with nothing changed: `busy` (it works, or something else is still running or about to start), `asks`, `draft` (something typed in the terminal was not sent), `no_conversation` (before the first message), `no_agent` (another agent), `refused` (Windows, PowerShell or a shell without the integration, and the Orchestrator and its workers).

**Messages.** The core keeps the last 4,000 items and at most 16 MiB of them, in memory only. Of one text it keeps 64 KiB, of a tool's input 8 KiB, of its result 16 KiB, of the input in a request 256 KiB. An answer holds at most 200 items and about 1 MiB. Earlier messages come from the last 16 MiB of Claude Code's own file, `transcript`, which is only read; its form is not documented, so what is not known in it is left out. What helpers of the agent say is not passed on, only the tool that started them. Anything else of an unknown kind becomes a `note` with that kind. Lines over 16 MiB and lines that are not JSON are skipped. Message text never gets into the database, the log or an error.

**Events**, only to a window that has sent `talk.attach`:

| event | data | |
|---|---|---|
| `talk.item` | `{chat, item}` | a new item, or a changed one in full: same `n` |
| `talk.text` | `{chat, n, text}` | goes to the end of the text of item `n`; at most every 50 ms |
| `talk.state` | `{chat, state, why}` | |
| `talk.reset` | `{chat, state, why, items, more, shortened}` | takes the place of all the window has of this talk. Sent when earlier messages have been read, and to a window that was too slow, whose queue is dropped like that of terminal output |

Events about one that `talk.older` has not given yet can come, and the window leaves them out. `talk.detach` or the end of the connection stops them; the agent goes on.

**Requests.** An `ask` with `state: "waiting"` is a tool that Claude Code will not use before `talk.answer` names its `request`. `allow: true` passes the input on unchanged. `allow: false` refuses, with `words` for the agent if the user gave some. With `questions` the answer is `allow: true` and `answers`, by the text of the question: a label or free text, or a list where `many`; or `words` in place of them. The first answer counts: any other, also of another window, is `answered`, and an unknown one `not_found`. When `cut` is set on an `ask`, the user does not see all that would be allowed, and the window has to say so. Requests are refused when the turn is stopped or the talk ends. `withdrawn` means that Claude Code does not ask any more. There is no "always allow".

Other errors: `no_talk` in a chat with another view, `ended`, `busy` while it is starting or takes nothing in, `idle` for `talk.interrupt` when it does not work, `invalid_params`.

`status` follows the talk: `working` from a message to the end of the turn, `needs_you` while a request waits and after a turn that failed, `finished`, and `idle` after `chat.seen` or a stopped turn. While a talk is `ended` the chat is `shell`. `quick.run` and `pull.send` send the text as a message; for an entry that is not to `run`, `quick.run` is refused with `talk`, and the window puts the text into its own field. `chat.setAccount` with `resume`, `history.open` and a restart bring a talk back as a talk.

### Tools
`core --tools` is an MCP server over standard input and output. An agent starts it; it passes every call on to the running core, which it finds through `SKANDA_SOCKET` and `SKANDA_CHAT`. No port is opened. Claude Code gets it beside the user's own servers, unless the user gives `--strict-mcp-config`. Without those variables, or without a core, it connects but has no tools.

| method | params | result |
|---|---|---|
| `tool.list` | `{key}` | `{tools}` as in MCP, of the groups that are on and meant for that chat |
| `tool.call` | `{key, tool, arguments}` | `{content}` as in MCP, once the user has allowed it and it is done |
| `tool.cancel` | `{call}`: the id of that request | |

Groups and tools are listed in `core/src/tools.rs`. A group can be off until the user switches it on, and its "allow" can end after a time. The first use of a group in a chat waits for the user as long as it takes; the chat is `needs_you` meanwhile. It fails at once with `no_window` while no window has sent `tools.offer`, as an older window never does, and with `refused` when the user says no.

Some tools the core carries out. Any other goes to one window that offers the group, as the event `tool.call {call, chat, group, tool, arguments}`. A window that closes ends the call, and one that does not answer within the time limit of that tool fails it with `timeout`.

The group `computer` controls the desktop (`core/src/hub/control.rs`). Its "allow" is for one chat at a time and never outlives the core. Coordinates are those of the last picture the chat was given; a call with others is refused, and so is one whose target is the window of Skanda. `tools.permit` with `allow` and `tools.switch` for this group fail with `refused` when the program that sends them was started in a chat. `core --stop-control` sends `control.stop` to the running core.

`SKANDA_CHAT` says which chat asks, but any program of the same user can claim it, or connect to the socket and answer in the user's place. The question protects against an agent that does more than the user wants, not against the user's own programs.

### Web pages
The group `browser` is carried out by the window (`window/src/main/browser.ts`), which has the page. Every answer is text, except that a picture follows one.

| tool | arguments | result |
|---|---|---|
| `browser_open` | `{address}` | address, title and HTTP status; opens a pane beside the chat if it has no page; 30 s |
| `browser_read` | | the page as lines of `[number] role "name"`, at most 40,000 characters; 10 s, as the others |
| `browser_click` | `{element}` | |
| `browser_type` | `{element?, text?, key?}` | ; `text` replaces what the field holds, at most 20,000 characters |
| `browser_picture` | | a JPEG of the part that shows, at most 1,400 pixels wide or high |
| `browser_console` | | the last 200 messages of the page, 500 characters of each |

`element` is a number of the last `browser_read`. A number of an earlier reading, or of a page that was left, is refused. Frames of other sites are not read. What comes from a page stands between two lines with a mark made anew for each answer. The core waits 5 s longer than the window, which gives the better reason.

### Orchestrator
`orchestrator.start` opens a chat named "Orchestrator", stores the user's "allow" for the group `orchestrator` with it, and starts Claude Code there. That chat has `SKANDA_ROLE=orchestrator`, which gives the agent its instructions through the MCP server, and `orchestrator.json` in place of `claude.json`, which also keeps Claude Code from asking about these five tools. The variable opens nothing: the core goes by its own record of the chat.

| tool | arguments | result |
|---|---|---|
| `start_worker` | `{name, task}` | `{worker, name}`; refused for a fifth one, and outside Git for a second one |
| `list_workers` | | `{workers: {worker, name, status, hasReport, changedFiles}[], atMost}`; `status` is `starting`, `working`, `needs_you`, `finished` or `ended` |
| `read_worker` | `{worker}` | `{worker, name, status, about, report}` |
| `message_worker` | `{worker, text}` | `{sent}`; refused, with the reason, unless the worker rests and nothing is typed there |
| `stop_worker` | `{worker}` | `{stopped, changedFilesToKeep}` |

`worker` is the `key` of its chat. Any other chat is refused these tools, whatever the user has answered, and so is an Orchestrator for a worker that is not its own.

The core makes the separate copy first and then opens the chat and types `claude` there. The task goes in, by the same way as a saved entry that runs, once the agent reports that it has started, and only when it did so inside its copy. A worker that has not started after 20 s is `needs_you`, as Claude Code then asks the user something.

The report is the `last_assistant_message` that Claude Code gives to its `Stop` hook. The hook sends it as `answer`, at most 30,000 characters, and only with `SKANDA_ROLE=worker`. The core holds it in memory until the next message to that worker.

News about workers is sent to the Orchestrator as a message, when its agent rests and nothing is typed there: at once for one that has finished or ended, after 3 s for one that still needs the user.

A core older than this has no group `orchestrator` in `tools`, and the window then shows no entry for it.

## Events
`chat.updated {chat: Chat}`, `chat.removed {chat: id}`, `pinned.updated {pinned}`, `joined.updated {joined}`, `awake.updated {awake}`, `history.changed {}`, `quick.updated {quick: Quick[]}`, `quick.held {chat: id, text}` (the window asks before it pastes), `tools.updated {tools: Tools}`, `control.acted {chat: id}` (an agent did something on the desktop; what is only in `control.actions`), `accounts.updated {accounts: Accounts}`, `account.switched {chat: id, account}` (a chat has changed its account by itself after a limit). `tool.call` goes only to the window that has to carry it out. For the four of a talk see Talks.

Several windows may connect. Events go to all; output goes only to attached ones. A slow window must never block a shell or another window.

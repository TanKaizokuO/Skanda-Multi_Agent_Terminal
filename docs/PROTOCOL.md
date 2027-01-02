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
  untouched: boolean; copy: null | { filesChanged: number; ready: boolean };
  load: number | null /* percent of the whole processor, while heavy and steady */; createdAt: number; lastUsedAt: number }
type HistoryItem = { key: string; title: string; folder: string; agent: string | null; closedAt: number; outside: boolean }
type Join = { path: string; into: string } /* `path` is shown as part of `into`; never more than one deep */
type State = { mainFolder: string | null; pinned: string[]; joined: Join[]; chats: Chat[]; home: string }
```
Paths are absolute. Times are Unix milliseconds.

## Requests
| method | params | result |
|---|---|---|
| `hello` | `{protocol: 1}` | `{protocol, version}`; must be first |
| `state.get` | | `State` |
| `settings.setMainFolder` | `{path}` | `State` |
| `chat.create` | `{folder?, cols, rows}` | `Chat`; default is the main folder, always a new shell |
| `folder.open` | `{path, cols, rows}` | `Chat`; reuses an untouched shell there |
| `chat.attach` | `{chat, cols, rows}` | `{chat}`, then one kind 1 frame with the replay, which never holds an OSC 52, then live output |
| `chat.detach` | `{chat}` | |
| `chat.seen` | `{chat}` | ; the user looks at it: `finished` becomes `idle` |
| `chat.resize` | `{chat, cols, rows}` | |
| `chat.rename` | `{chat, title}` | `Chat` |
| `chat.reorder` | `{chats}` | ; these chats, in this order, share out the places they had |
| `chat.close` | `{chat, force?}` | refuses with `busy` when something runs in it and `force` is not true |
| `folder.pin` / `folder.unpin` | `{path}` | `{pinned}` |
| `folder.reorder` | `{pinned}` | `{pinned}` |
| `folder.join` | `{path, into}` | `{joined}`; what was in `path` moves along. A chat's `folder` stays the real one |
| `folder.split` | `{path}` | `{joined}` |
| `history.list` | `{folder, query?, limit?}` | `HistoryItem[]`, newest first, from every folder that is one with `folder`. An item found only by a command that ran in it carries that `command` |
| `history.open` | `{key, cols, rows}` | `Chat` |
| `copy.keep` | `{chat, mark?}` | `Chat`; `conflict` with one file per line, and nothing changed, when both sides changed the same lines and `mark` is not true |
| `copy.discard` | `{chat}` | `Chat` |
| `core.shutdown` | `{force}` | refuses with `busy` when agents work and `force` is false. Used chats stay open for the next start |

## Agents
The shell integration starts Claude Code with `--settings <data folder>/shell/claude.json`. Its hooks run `core --hook`, which passes on the event, the session id, the folder, the tool's name and how a session started (`source`), never what was typed or answered:

| method | params | result |
|---|---|---|
| `agent.report` | `{key, event, session, cwd, tool, helper, source}` | |
| `agent.place` | `{key, agent, cwd, old}` | `{folder?}`: where an agent that is about to start has to run, when not here |

`core --place` asks for the second one before any known agent starts. The core then makes a separate copy if another agent is in the same repository.

`copy.ready` is true when files have changed and the agent is not at work. While the agent stays, Keep and Discard leave it its copy; after it has left they delete it.

`status` of an agent that sends no reports follows its output: steady output after Enter is `working`, 4 s of silence after that `finished`, and a terminal notification that asks something `needs_you`.

`load` counts everything started in the chat, also programs that run on after whoever started them has ended. It is set after 30 s above 25%, in steps of 5, looked at every 5 s, and `null` again after two looks below. Linux only; elsewhere it is always `null`.

`history.open` of a chat with an `agent` types the command that brings its conversation back. At its start the core opens every used chat of the last run again, and does the same for agents that were running.

## Events
`chat.updated {chat: Chat}`, `chat.removed {chat: id}`, `pinned.updated {pinned}`, `joined.updated {joined}`, `history.changed {}`.

Several windows may connect. Events go to all; output goes only to attached ones. A slow window must never block a shell or another window.

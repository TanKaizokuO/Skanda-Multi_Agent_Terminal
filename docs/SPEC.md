# Spec

A calm, terminal-first desktop app for solo developers who use CLI coding agents. Linux, macOS, Windows. Free for noncommercial use, source available.

**The terminal is the chat, and folders remember the chats done in them.** The behaviour in `mock/index.html` was approved by the owner on 2026-12-27 and is the reference when this file is silent.

## Words
Use "folder", "chat", "separate copy". Never show "project", "worktree" or a branch name in the interface (a details popover may).

## Behaviour
1. Two areas: the sidebar, and one to four panes with one slim line above them. That line holds the tabs: the open chats of the folder on screen, never those of other folders. No file tree, editor, browser or diff viewer.
   A new window has one pane. Splitting it opens a new chat beside or below; a tab dragged into the panes, or "Show at the right" and "Show below" in its right click menu, shows a chat that is open already. The edges can be dragged. Only one pane has the keyboard. It is marked, and it decides the tabs, the path and the history. Closing a pane leaves its chat open as a tab, and closing a chat closes its pane.
   A chat is never in two panes: choosing one that is on screen goes to its pane. Any other chat of the folder takes the pane with the keyboard. Each folder remembers its panes, also after a restart, and choosing a chat of another folder shows that folder's panes. A chat that moves to another folder stays in its pane.
2. New chat = plain shell at the main folder (chosen at first launch). Any CLI agent is started by typing its command.
3. Sidebar order: New chat, pinned folders (user order), other folders with an open chat, History drop-down.
4. Clicking a folder name hides or shows its chats, and never opens one; this is remembered. A hidden folder shows how many chats it has and the mark of one that needs the user. The + beside the name always opens a new chat there, and a key does the same for the folder on screen. "New chat here" in its right click menu shows an untouched shell (no command entered) of that folder instead, if there is one.
   The switcher goes to any chat, folder or old chat, the chats shown last first, so that Enter alone goes back to the chat before. Choosing a folder goes to the chat last used in it, and opens one only when it has none.
5. A chat is listed under the nearest pinned folder that contains it, else under its own folder. A chat in an outer folder never takes in the chats of the folders inside it. Under a pinned folder, an inner folder's name is shown in small text.
   The user can drag a folder onto another one to have both as one: one name, one list, one line of tabs, one history. The app never does this by itself. The folder's name is then shown in small text beside its chats, and the + opens chats in the folder that took it in. The right click menu opens a chat in the other folder, or takes it out again; the menu of a chat or tab that came with it takes it out too. Nothing moves on disk, and every chat, copy and agent keeps its real folder. A pin dropped at the edge of another pin changes the order instead.
   Chats with the same name in one folder are numbered, the oldest first. Dragging a tab changes the order in the sidebar too.
6. A plain shell belongs to its current folder. Once an agent has done work, the chat stays with the first folder an agent worked in. An agent started at the main folder that moves itself belongs to the folder it moved to.
7. History is closed at every start. It follows the chat on screen and covers its folder and everything inside. Sessions from outside this app are a separate group. Clicking an entry opens it live, and the agent resumes (Claude Code; other agents are not started again). After a restart of the computer, or after "Stop them", every used chat opens again by itself at the next start, and agents that were running resume. Search looks at names, folders and the commands that were run.
8. Closing a chat moves it to History; an untouched shell disappears. If something is still running in it, the app asks first. A key brings back the chat closed last. Agent chats are kept fully; plain shells keep only folder, time and commands, never output.
9. Status: needs you, working, idle, finished. Desktop notification only when the window is not in use.
   Beside the status, a chat shows how much of the processor it uses, but only when that is much (25% of the whole computer) and lasts (30 seconds). It counts everything started there, also what an agent left running in the background after it finished. A hidden folder shows the sum of its chats. Linux only for now.
10. Separate copies: the first agent in a folder works directly in it. If another agent is already active in the same Git repository, a new agent gets its own Git worktree, made from the last commit. The user is told, not asked. Changes reach the real folder only through "Keep changes", as edits that are not committed; where both sides changed the same lines the user is asked first. "Discard" confirms first. A copy with changes is never deleted by itself, also when its chat is closed.
11. Closing the window while agents work asks: keep running, stop, or cancel.
12. Settings: main folder, text size, theme, notifications, whether programs may copy, keeping the computer awake, the saved commands and prompts, and the letters of the app's keys. A program in the pane with the keyboard may put text on the clipboard (OSC 52) unless that is switched off, and the app says when one did. No program can read the clipboard, and old output copies nothing. The window comes back with the size and place it had. A folder can be opened in the file manager or in an installed editor; the app itself shows no files.
   The computer can be kept from sleeping: never (the usual), while agents work, or always. An agent that waits for an answer does not count as working. It holds with no window open, and does not stop a closed lid. Keeping the screen on is not meant, but `swayidle` goes by the same lock, so with it the screen then neither turns off nor locks. If the computer cannot be kept awake, the app says so once.
13. Files and folders dropped on a terminal are typed at its cursor as quoted paths, and nothing runs. A drop with a line break or another control character in a name is refused.
14. Agent tools: an agent can work with the app through tools it is offered (MCP). Claude Code gets them by itself, beside the user's own servers; other agents can be pointed at the same command by hand. Tools come in groups. The first time an agent uses a group, its chat needs the user, and a box in that chat asks: allow for this chat, not now, or never. The box never takes the keyboard. The answer is kept with the chat and can be taken back in Settings, where a group can also be switched off for all chats. Strong groups are off until the user switches them on, and allowed only for a limited time. A refused agent is told so.
    The first group sees the names, folders and states of the open chats, never what is on their screens.
    The question guards against an agent that does more than the user wants. It is no defence against the user's own programs, which can claim to be any chat.
15. The user can save a command or an agent prompt under a name, for every folder or for one folder; a folder's entries show in it, in the folders inside it, and in folders put together with it. The switcher lists them (Enter runs one in the chat on screen, Shift+Enter in a new chat), and so does the right click menu of a + (a new chat). The text goes in as a paste. Enter follows only when the entry is set to run at once and the chat is at a shell prompt or has an agent that is not asking something; otherwise it is only typed. Where each line would run by itself, the user is asked first. A shell that does not report its prompt never gets Enter.

## Architecture
- `core/` Rust background program. Owns shells, folders, history, search, separate copies and every rule above.
- `window/` Electron + React + TypeScript. Display only: never touches files, Git or terminals; it only exchanges messages (`docs/PROTOCOL.md`). It must stay replaceable by a Rust window later.
- Terminal output never passes through React state.

## Speed targets
Typing-ready under 1 s from launch. Key press to screen under 20 ms. Chat switch under 50 ms. History search under 100 ms. Large output never freezes the window.

## Privacy
Everything stays on the user's computer. No telemetry, no accounts, no network calls by the app itself. Agent tools use the same socket and open no port; what a tool returns goes to the agent that asked, and so to the service behind that agent. The socket and data folder are readable only by the user. Terminal output and typed input are never written to logs.

//! The rules of SPEC.md 3 to 8. No I/O here.

use crate::agent;
use serde::Serialize;

/// A folder that the user has put into another one, to have both as one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Join {
    pub path: String,
    pub into: String,
}

/// Whose path rules apply. All three are built everywhere, so that each is
/// tested on every system.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Paths {
    Unix,
    /// Ignores case, as the usual macOS volume does.
    Mac,
    /// Drive letters and UNC, both slashes, ignores case.
    Windows,
}

/// The rules of the system this core runs on.
pub const PATHS: Paths = if cfg!(windows) {
    Paths::Windows
} else if cfg!(target_os = "macos") {
    Paths::Mac
} else {
    Paths::Unix
};

fn is_slash(c: char) -> bool {
    c == '\\' || c == '/'
}

/// `server\share\rest` as a root and what follows it.
fn unc(path: &str) -> Option<(String, &str)> {
    let (server, rest) = path.split_once(is_slash)?;
    let (share, rest) = rest.split_once(is_slash).unwrap_or((rest, ""));
    let named = !matches!(server, "" | "." | "?") && !share.is_empty();
    named.then(|| (format!("\\\\{server}\\{share}"), rest))
}

/// The root of a Windows path (`C:\` or `\\server\share`) and what follows it.
/// `None` when the path depends on a current drive or folder.
fn windows_root(mut path: &str) -> Option<(String, &str)> {
    // The long form that Windows itself gives out.
    if let Some(rest) = path.strip_prefix(r"\\?\") {
        if let Some(rest) = rest.strip_prefix(r"UNC\") {
            return unc(rest);
        }
        path = rest;
    } else if let Some(rest) = path.strip_prefix(is_slash) {
        if let Some(rest) = rest.strip_prefix(is_slash) {
            return unc(rest);
        }
        // `/C:/x`, the path of a file URL.
        path = rest;
    }
    match path.as_bytes() {
        [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic() => {
            let root = format!("{}:\\", char::from(drive.to_ascii_uppercase()));
            Some((root, &path[3..]))
        }
        _ => None,
    }
}

impl Paths {
    fn separator(self) -> char {
        if self == Self::Windows { '\\' } else { '/' }
    }

    /// An absolute path as its root and its parts, `.` and `..` resolved.
    fn split(self, path: &str) -> Option<(String, Vec<&str>)> {
        let (root, rest) = match self {
            Self::Windows => windows_root(path)?,
            Self::Unix | Self::Mac => ("/".into(), path.strip_prefix('/')?),
        };
        let mut parts = Vec::new();
        for part in rest.split(|c| c == '/' || c == self.separator()) {
            match part {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                part => parts.push(part),
            }
        }
        Some((root, parts))
    }

    fn same_name(self, a: &str, b: &str) -> bool {
        let lower = |s: &str| s.chars().flat_map(char::to_lowercase).collect::<String>();
        a == b || (self != Self::Unix && lower(a) == lower(b))
    }

    /// Is `path` the folder `root` or inside it? Compares whole path components.
    pub fn within(self, path: &str, root: &str) -> bool {
        let (Some((disk, parts)), Some((of, above))) = (self.split(path), self.split(root)) else {
            return false;
        };
        self.same_name(&disk, &of)
            && parts.len() >= above.len()
            && above.iter().zip(&parts).all(|(a, b)| self.same_name(a, b))
    }

    /// Do two paths name the same folder, going by the text alone?
    pub fn same(self, a: &str, b: &str) -> bool {
        self.within(a, b) && self.within(b, a)
    }

    /// An absolute path without `.`, `..` or a trailing separator. Symlinks are kept.
    pub fn normalize(self, path: &str) -> Option<String> {
        if path.len() > 4096 || path.contains('\0') {
            return None;
        }
        let (mut out, parts) = self.split(path)?;
        if !parts.is_empty() {
            let separator = self.separator();
            if !out.ends_with(separator) {
                out.push(separator);
            }
            out.push_str(&parts.join(&separator.to_string()));
        }
        Some(out)
    }

    /// The sidebar folder a chat in `folder` is listed under: the nearest pinned
    /// one that holds it, else its own. Other chats never change that; `open`,
    /// their folders, only settles how a folder's name is written. The main
    /// folder does not swallow what is inside it, even when pinned.
    pub fn listing(
        self,
        folder: &str,
        main: Option<&str>,
        pinned: &[String],
        open: &[&str],
    ) -> String {
        let is_main = |p: &str| main.is_some_and(|m| self.same(p, m));
        if let Some(main) = main.filter(|_| is_main(folder)) {
            return main.to_owned();
        }
        let pin = pinned
            .iter()
            .filter(|p| !is_main(p) && self.within(folder, p))
            .max_by_key(|p| p.len());
        if let Some(pin) = pin {
            return pin.clone();
        }
        open.iter()
            .find(|o| self.same(folder, o))
            .map_or_else(|| folder.to_owned(), |o| (*o).to_owned())
    }

    /// `folder` as a join names it. Such a folder is listed as itself, so that
    /// a later pin around it does not take apart what the user put together.
    pub fn named(self, folder: &str, joined: &[Join]) -> Option<String> {
        let mut names = joined.iter().flat_map(|j| [&j.path, &j.into]);
        names.find(|p| self.same(folder, p)).cloned()
    }

    /// The joins after `path` was put into `into`. They stay one deep: what was
    /// in `path` moves along. `None` when both are one already.
    pub fn join(self, joined: &[Join], path: &str, into: &str) -> Option<Vec<Join>> {
        let host = joined.iter().find(|j| self.same(&j.path, into));
        let into = host.map_or(into, |j| &j.into);
        if self.same(path, into) {
            return None;
        }
        let mut next = self.split_off(joined, path);
        for join in &mut next {
            if self.same(&join.into, path) {
                into.clone_into(&mut join.into);
            }
        }
        next.push(Join {
            path: path.to_owned(),
            into: into.to_owned(),
        });
        Some(next)
    }

    /// The joins after `path` was taken out again.
    pub fn split_off(self, joined: &[Join], path: &str) -> Vec<Join> {
        let stay = joined.iter().filter(|j| !self.same(&j.path, path));
        stay.cloned().collect()
    }

    /// `folder` and all that is one with it.
    pub fn together(self, folder: &str, joined: &[Join]) -> Vec<String> {
        let host = joined.iter().find(|j| self.same(&j.path, folder));
        let host = host.map_or(folder, |j| &j.into);
        let parts = joined.iter().filter(|j| self.same(&j.into, host));
        std::iter::once(host.to_owned())
            .chain(parts.map(|j| j.path.clone()))
            .collect()
    }

    /// Is a saved entry for `own` one of those of `folder`? It is in its folder
    /// and all inside it, and folders put together count as one.
    pub fn offers(self, folder: &str, own: Option<&str>, joined: &[Join]) -> bool {
        own.is_none_or(|own| {
            let scopes = self.together(own, joined);
            scopes.iter().any(|s| self.within(folder, s))
        })
    }

    /// The shell to show instead of opening another one in `folder`:
    /// `(id, cwd, touched, exited)`.
    pub fn reusable<'a>(
        self,
        chats: impl IntoIterator<Item = (u32, &'a str, bool, bool)>,
        folder: &str,
    ) -> Option<u32> {
        chats
            .into_iter()
            .find(|&(_, cwd, touched, exited)| !touched && !exited && self.same(cwd, folder))
            .map(|(id, ..)| id)
    }

    /// `path` with the home folder written as `~`, with `/` between its parts.
    pub fn tilde(self, path: &str, home: &str) -> String {
        match (self.split(path), self.split(home)) {
            (Some((_, parts)), Some((_, above))) if self.within(path, home) => {
                let rest = &parts[above.len()..];
                if rest.is_empty() {
                    "~".into()
                } else {
                    format!("~/{}", rest.join("/"))
                }
            }
            _ => path.to_owned(),
        }
    }

    /// Does a history entry belong to the view of `scope`, filtered by `query`?
    pub fn in_history(
        self,
        folder: &str,
        title: &str,
        scope: &str,
        query: &str,
        home: &str,
    ) -> bool {
        let plain = |s: String| {
            let s = s.to_lowercase();
            if self == Self::Windows {
                s.replace('\\', "/")
            } else {
                s
            }
        };
        self.within(folder, scope)
            && (query.is_empty()
                || plain(format!("{title} {}", self.tilde(folder, home)))
                    .contains(&plain(query.to_owned())))
    }
}

/// The shell of a new chat on Windows: PowerShell 7, else Windows PowerShell,
/// else cmd.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn windows_shell(
    env: impl Fn(&str) -> Option<String>,
    exists: impl Fn(&str) -> bool,
) -> String {
    let path = env("PATH").unwrap_or_default();
    let on_path = path
        .split(';')
        .map(|dir| dir.trim_matches('"'))
        .filter(|dir| windows_root(dir).is_some())
        .map(|dir| format!("{}\\pwsh.exe", dir.trim_end_matches(['\\', '/'])));
    let installed = env("ProgramFiles").map(|d| format!("{d}\\PowerShell\\7\\pwsh.exe"));
    let system = env("SystemRoot")
        .map(|d| format!("{d}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"));
    on_path
        .chain(installed)
        .chain(system)
        .find(|shell| exists(shell))
        .or_else(|| env("ComSpec"))
        .unwrap_or_else(|| "cmd.exe".into())
}

/// Commands that start with a space are private.
pub fn stores_command(command: &str) -> bool {
    !command.starts_with(' ') && !command.trim().is_empty()
}

/// Where the first of several commands on a line ends: at `&&`, `;` or a new
/// line outside quotes.
fn command_end(line: &str) -> Option<usize> {
    let mut quote = None;
    let mut chars = line.char_indices();
    while let Some((at, c)) = chars.next() {
        match (quote, c) {
            (Some(open), c) if c == open => quote = None,
            (None, '\'' | '"') => quote = Some(c),
            (None | Some('"'), '\\') => {
                chars.next();
            }
            (None, ';' | '\n') => return Some(at),
            (None, '&') if line[at..].starts_with("&&") => return Some(at),
            _ => {}
        }
    }
    None
}

/// The title a command gives a plain shell, if any. `cd app && make` goes by
/// what follows the `cd`.
pub fn command_title(command: &str) -> Option<String> {
    const PLAIN: [&str; 6] = ["cd", "ls", "pwd", "clear", "help", "exit"];
    if !stores_command(command) {
        return None;
    }
    let mut rest = command;
    loop {
        let end = command_end(rest);
        let first = &rest[..end.unwrap_or(rest.len())];
        match first.split_whitespace().next().unwrap_or_default() {
            // An agent goes by its name, whatever it was started with.
            name if agent::known(name).is_some() => {
                return agent::known(name).map(|(_, title)| title.into());
            }
            name if name.is_empty() || PLAIN.contains(&name) => {
                rest = rest[end?..].trim_start_matches(['&', ';', '\n']);
            }
            _ => break,
        }
    }
    let line: String = rest
        .trim()
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(30)
        .collect();
    Some(line.trim_end().to_owned())
}

/// The agent a command line starts, also after a `cd`.
pub fn command_agent(command: &str) -> Option<&'static str> {
    let mut rest = command.trim_start();
    loop {
        let end = command_end(rest);
        let first = &rest[..end.unwrap_or(rest.len())];
        let words = first.split_whitespace();
        // `KEY=value claude`
        let name = words.into_iter().find(|w| !w.contains('='))?;
        let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
        if let Some((id, _)) = agent::known(name) {
            return Some(id);
        }
        rest = rest[end?..].trim_start_matches(['&', ';', '\n', ' ']);
    }
}

/// What happens to a chat whose shell has ended.
#[derive(Debug, PartialEq, Eq)]
pub enum ExitAction {
    /// Close it, as if the user had.
    Close,
    /// Keep it as `exited` so that the output can still be read.
    Keep,
}

/// A shell that ends by itself (`exit`, Ctrl-D) closes its chat. A killed
/// shell, or one that failed before any command, stays visible.
pub fn on_exit(signalled: bool, code: u32, touched: bool) -> ExitAction {
    if signalled || (!touched && code != 0) {
        ExitAction::Keep
    } else {
        ExitAction::Close
    }
}

/// The text of a saved entry as it is kept: lines end in `\n`, and none at the
/// end, which would run it where pastes are not marked. `None` for nothing, and
/// for other control characters, which could end a paste early or act as keys.
pub fn quick_text(text: &str) -> Option<String> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let text = text.trim_end();
    let strange = |c: char| c.is_control() && c != '\n' && c != '\t';
    (!text.is_empty() && text.len() <= QUICK_LIMIT && !text.contains(strange))
        .then(|| text.to_owned())
}

const QUICK_LIMIT: usize = 64 << 10;

/// Is `new` the same set of folders as `old`, in any order?
pub fn is_reorder(new: &[String], old: &[String]) -> bool {
    let sorted = |v: &[String]| {
        let mut v = v.to_vec();
        v.sort();
        v
    };
    sorted(new) == sorted(old)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Paths::{Mac, Unix, Windows};

    fn pins(p: &[&str]) -> Vec<String> {
        p.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn boundaries() {
        assert!(Unix.within("/a/b", "/a/b"));
        assert!(Unix.within("/a/b/c", "/a/b"));
        assert!(!Unix.within("/a/bc", "/a/b"));
        assert!(!Unix.within("/a", "/a/b"));
        assert!(Unix.within("/a", "/"));
    }

    #[test]
    fn normalizing() {
        assert_eq!(Unix.normalize("/a/./b/../c/").as_deref(), Some("/a/c"));
        assert_eq!(Unix.normalize("/..").as_deref(), Some("/"));
        assert_eq!(Unix.normalize("a/b"), None);
        assert_eq!(Unix.normalize(""), None);
        assert_eq!(Unix.normalize("/a\0"), None);
    }

    #[test]
    fn listed_under_pins_and_own_folders() {
        let main = Some("/h/p");
        let pinned = pins(&["/h/p/app", "/h/p/app/back"]);
        let open = ["/h/p/app/back/src", "/h/p/flow", "/h/p/flow/api"];
        let list = |f| Unix.listing(f, main, &pinned, &open);
        assert_eq!(list("/h/p/app/back/src"), "/h/p/app/back", "nearest pin");
        assert_eq!(list("/h/p/app/mobile"), "/h/p/app");
        assert_eq!(list("/h/p/flow/api"), "/h/p/flow/api", "its own folder");
        assert_eq!(list("/h/p/flowers"), "/h/p/flowers");
        assert_eq!(list("/h/p"), "/h/p");
        assert_eq!(list("/h/p/new"), "/h/p/new", "main does not swallow");
        let open = ["/h", "/h/p", "/h/p/new"];
        for main in [main, Some("/h"), None] {
            let listed = Unix.listing("/h/p/new", main, &[], &open);
            assert_eq!(listed, "/h/p/new", "a chat further out takes nothing in");
        }
        assert_eq!(Unix.listing("/h/p", main, &pins(&["/h"]), &open), "/h/p");
    }

    #[test]
    fn untouched_shells_are_reused() {
        let chats = [
            (1, "/a", true, false),
            (2, "/a", false, true),
            (3, "/a/b", false, false),
        ];
        assert_eq!(Unix.reusable(chats, "/a"), None);
        assert_eq!(Unix.reusable(chats, "/a/b"), Some(3));
    }

    #[test]
    fn history_scope_and_query() {
        let hit = |f, scope, q| Unix.in_history(f, "Fix Sync", scope, q, "/h");
        assert!(hit("/h/a/b", "/h/a/b", ""));
        assert!(hit("/h/a/b/c", "/h/a/b", ""));
        assert!(!hit("/h/a/bc", "/h/a/b", ""));
        assert!(!hit("/h/a", "/h/a/b", ""));
        assert!(hit("/h/a", "/h", "fix s"));
        assert!(hit("/h/a", "/h", "~/A"));
        assert!(!hit("/h/a", "/h", "zzz"));
        assert_eq!(Unix.tilde("/h", "/h"), "~");
        assert_eq!(Unix.tilde("/hx", "/h"), "/hx");
    }

    #[test]
    fn commands_and_titles() {
        assert!(stores_command("make"));
        assert!(!stores_command(" secret"));
        assert!(!stores_command(""));
        assert_eq!(command_title("cargo test").as_deref(), Some("cargo test"));
        assert_eq!(command_title("cd /tmp"), None);
        assert_eq!(command_title(" make"), None);
        assert_eq!(command_title("claude").as_deref(), Some("Claude Code"));
        let resumed = command_title("claude --resume 'a b'");
        assert_eq!(resumed.as_deref(), Some("Claude Code"));
        assert_eq!(command_title("codex").as_deref(), Some("Codex"));
        assert_eq!(command_title(" claude"), None);
        let after_cd = command_title("cd ~/a && claude --resume");
        assert_eq!(after_cd.as_deref(), Some("Claude Code"));
        assert_eq!(command_title("clear;codex").as_deref(), Some("Codex"));
        assert_eq!(command_title("cd a && make").as_deref(), Some("make"));
        assert_eq!(command_title("cd a && ls;"), None);
        for folder in [r"'a;b ''c'''", r#""a && claude""#, r"a\;claude"] {
            assert_eq!(command_title(&format!("cd {folder}")), None);
            let title = command_title(&format!("cd {folder}; claude"));
            assert_eq!(title.as_deref(), Some("Claude Code"), "{folder}");
        }
        let quoted = "echo 'x && claude'";
        assert_eq!(command_title(quoted).as_deref(), Some(quoted));
        assert_eq!(command_title("claude-x").as_deref(), Some("claude-x"));
        assert_eq!(command_title(&"é".repeat(40)).unwrap().chars().count(), 30);
        assert_eq!(command_title("a\nb").as_deref(), Some("a b"));
    }

    #[test]
    fn commands_that_start_an_agent() {
        assert_eq!(command_agent("claude --resume"), Some("claude"));
        assert_eq!(command_agent("cd app && codex 'x; y'"), Some("codex"));
        assert_eq!(command_agent("KEY=1 ~/.local/bin/claude"), Some("claude"));
        assert_eq!(command_agent("cat claude"), None);
        assert_eq!(command_agent("cd claude"), None);
        assert_eq!(command_agent(""), None);
    }

    #[test]
    fn exits() {
        assert_eq!(on_exit(false, 0, false), ExitAction::Close);
        assert_eq!(on_exit(false, 1, true), ExitAction::Close);
        assert_eq!(on_exit(false, 1, false), ExitAction::Keep);
        assert_eq!(on_exit(true, 1, true), ExitAction::Keep);
    }

    #[test]
    fn folders_put_together_stay_one_deep() {
        let of = |pairs: &[(&str, &str)]| -> Vec<Join> {
            let join = |&(path, into): &(&str, &str)| Join {
                path: path.into(),
                into: into.into(),
            };
            pairs.iter().map(join).collect()
        };
        let one = Unix.join(&[], "/b", "/a").unwrap();
        assert_eq!(one, of(&[("/b", "/a")]));
        assert_eq!(Unix.join(&one, "/b", "/a").unwrap(), one, "twice");
        assert_eq!(Unix.join(&one, "/a", "/a"), None);
        assert_eq!(Unix.join(&one, "/a", "/b"), None, "no circle");
        let host = of(&[("/b", "/a"), ("/c", "/a")]);
        assert_eq!(Unix.join(&one, "/c", "/b").unwrap(), host, "into a part");
        let moved = of(&[("/b", "/c"), ("/a", "/c")]);
        assert_eq!(Unix.join(&one, "/a", "/c").unwrap(), moved, "with parts");
        let other = of(&[("/b", "/c")]);
        assert_eq!(Unix.join(&one, "/b", "/c").unwrap(), other, "elsewhere");

        assert_eq!(Unix.together("/b", &host), ["/a", "/b", "/c"]);
        assert_eq!(Unix.together("/a", &host), ["/a", "/b", "/c"]);
        assert_eq!(Unix.together("/b/src", &host), ["/b/src"]);
        assert_eq!(Unix.split_off(&host, "/b"), of(&[("/c", "/a")]));
        assert_eq!(Unix.split_off(&host, "/a"), host);

        assert_eq!(Unix.named("/b", &one).as_deref(), Some("/b"));
        assert_eq!(Unix.named("/a", &one).as_deref(), Some("/a"));
        assert_eq!(Unix.named("/b/src", &one), None);
        assert_eq!(Mac.named("/B", &one).as_deref(), Some("/b"));
        assert_eq!(Mac.join(&one, "/A", "/b"), None);
    }

    #[test]
    fn reorder_must_keep_the_set() {
        let old = pins(&["/a", "/b"]);
        assert!(is_reorder(&pins(&["/b", "/a"]), &old));
        assert!(!is_reorder(&pins(&["/a"]), &old));
        assert!(!is_reorder(&pins(&["/a", "/a"]), &old));
    }

    #[test]
    fn windows_paths() {
        let n = |p| Windows.normalize(p);
        assert_eq!(n(r"c:\a\.\b\..\c\").as_deref(), Some(r"C:\a\c"));
        assert_eq!(n("C:/a//b/").as_deref(), Some(r"C:\a\b"));
        assert_eq!(n(r"C:\..").as_deref(), Some(r"C:\"));
        assert_eq!(n("/C:/a%").as_deref(), Some(r"C:\a%"), "from a file URL");
        assert_eq!(n(r"\\?\C:\a").as_deref(), Some(r"C:\a"));
        assert_eq!(n("//server/share/a/..").as_deref(), Some(r"\\server\share"));
        assert_eq!(n(r"\\server\share\a").as_deref(), Some(r"\\server\share\a"));
        assert_eq!(
            n(r"\\?\UNC\server\share\a").as_deref(),
            Some(r"\\server\share\a")
        );
        for relative in [
            "a",
            r"a\b",
            "C:",
            "C:a",
            r"\a",
            "/home/x",
            r"\\server",
            r"\\.\pipe\x",
            "",
        ] {
            assert_eq!(n(relative), None, "{relative}");
        }

        assert!(Windows.within(r"C:\A\b", r"c:\a"));
        assert!(Windows.within(r"C:\a\b", "C:/a/B/"));
        assert!(Windows.within(r"C:\a", r"C:\"));
        assert!(Windows.within(r"C:\Ünï\x", r"c:\ünÏ"));
        assert!(!Windows.within(r"C:\a\bc", r"C:\a\b"));
        assert!(!Windows.within(r"D:\a", r"C:\a"));
        assert!(Windows.within(r"\\Server\Share\a", r"\\server\share"));
        assert!(!Windows.within(r"\\server\share2", r"\\server\share"));
    }

    #[test]
    fn windows_folders() {
        let main = Some(r"C:\Users\me\p");
        let pinned = pins(&[r"C:\Users\me\p\App", r"C:\Users\me\p\App\back"]);
        let open = [r"C:\Users\me\p\flow", r"C:\Users\me\p\FLOW\api"];
        let list = |f| Windows.listing(f, main, &pinned, &open);
        assert_eq!(
            list(r"c:\users\me\p\app\BACK\src"),
            pinned[1],
            "nearest pin"
        );
        assert_eq!(list(r"C:\Users\me\p\app\mobile"), pinned[0]);
        assert_eq!(
            list(r"C:\Users\me\p\FLOW"),
            open[0],
            "one folder, two cases"
        );
        assert_eq!(list(r"C:\Users\me\p\flow\api"), open[1], "its own folder");
        assert_eq!(
            list(r"C:\Users\me\P"),
            r"C:\Users\me\p",
            "the main folder's case"
        );
        assert_eq!(list(r"C:\Users\me\p\flowers"), r"C:\Users\me\p\flowers");
        let chats = [(1, r"C:\A", false, false)];
        assert_eq!(Windows.reusable(chats, r"c:\a"), Some(1));

        let home = r"C:\Users\me";
        let hit = |f, scope, q| Windows.in_history(f, "Fix Sync", scope, q, home);
        assert!(hit(r"C:\Users\me\a\b", r"c:\users\ME\a", ""));
        assert!(!hit(r"C:\Users\me\ab", r"C:\Users\me\a", ""));
        assert!(hit(r"C:\Users\me\a\b", home, "~/a/b"));
        assert!(hit(r"C:\Users\me\a\b", home, r"~\A\B"));
        assert_eq!(Windows.tilde(r"c:\users\me", home), "~");
        assert_eq!(Windows.tilde(r"C:\Users\meg", home), r"C:\Users\meg");
    }

    #[test]
    fn mac_paths_ignore_case() {
        let support = "/Users/me/Library/Application Support";
        assert!(Mac.within("/users/ME/library/application support/x", support));
        assert!(!Mac.within("/Users/me/Library/Application Supports", support));
        assert!(!Unix.within("/users/me", "/Users/me"));
        assert_eq!(
            Mac.normalize("/Users/me/A/").as_deref(),
            Some("/Users/me/A")
        );
        let pinned = pins(&["/Users/me/p/App"]);
        let listed = Mac.listing("/Users/me/p/app/src", None, &pinned, &[]);
        assert_eq!(listed, "/Users/me/p/App");
        assert_eq!(Mac.tilde("/users/me/a", "/Users/me"), "~/a");
    }

    #[test]
    fn windows_default_shell() {
        let env = |name: &str| {
            let value = match name {
                "PATH" => r#"rel;"C:\Tools\";C:\Other"#,
                "ProgramFiles" => r"C:\Program Files",
                "SystemRoot" => r"C:\Windows",
                "ComSpec" => r"C:\Windows\System32\cmd.exe",
                _ => return None,
            };
            Some(value.to_owned())
        };
        let found = |there: &[&str]| windows_shell(env, |p| there.contains(&p));
        let core = r"C:\Program Files\PowerShell\7\pwsh.exe";
        let old = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";
        assert_eq!(
            found(&[old, core, r"C:\Tools\pwsh.exe"]),
            r"C:\Tools\pwsh.exe"
        );
        assert_eq!(found(&[old, core]), core);
        assert_eq!(found(&[old]), old);
        assert_eq!(found(&[]), r"C:\Windows\System32\cmd.exe");
        assert_eq!(windows_shell(|_| None, |_| false), "cmd.exe");
    }

    #[test]
    fn an_entry_is_offered_in_its_folder_and_all_that_is_one_with_it() {
        let joined = Unix.join(&[], "/b", "/a").unwrap();
        let offers = |folder, own| Unix.offers(folder, own, &joined);
        assert!(offers("/x", None));
        assert!(offers("/x", Some("/x")) && offers("/x/src", Some("/x")));
        assert!(!offers("/x", Some("/x/src")) && !offers("/xy", Some("/x")));
        // Put together: both ways, and inside either.
        assert!(offers("/a", Some("/b")) && offers("/b/src", Some("/a")));
        assert!(!offers("/c", Some("/a")) && !offers("/c", Some("/b")));
    }

    #[test]
    fn the_text_of_an_entry_ends_no_paste_and_no_line() {
        assert_eq!(quick_text("a\r\nb\rc\td\n\n").unwrap(), "a\nb\nc\td");
        for bad in ["", " \n", "a\x1b[201~", "a\0", "a\x07", "a\u{9b}"] {
            assert_eq!(quick_text(bad), None, "{bad:?}");
        }
        assert_eq!(quick_text(&"x".repeat(QUICK_LIMIT + 1)), None);
    }
}

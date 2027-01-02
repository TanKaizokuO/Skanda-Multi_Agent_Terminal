//! Separate copies: a second agent in a Git repository works in a worktree of
//! its own, below the data folder. Its changes reach the real folder as plain
//! edits, and only when the user asks for them.
//!
//! Everything here waits for Git, so it runs without the lock of the hub.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::ffi::OsStr;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Mutex, PoisonError};

/// The copy a chat works in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Copy {
    /// The top of the user's repository.
    pub folder: String,
    pub path: String,
    /// The commit whose files both sides started from.
    pub base: String,
}

impl Copy {
    /// The folder in the copy that stands for `folder` of the repository; the
    /// whole copy when `folder` is not inside it, or not in the copy.
    pub fn shows(&self, folder: &str) -> String {
        let inside = Path::new(folder).strip_prefix(&self.folder).ok();
        let there = inside.map(|inside| Path::new(&self.path).join(inside));
        match there.filter(|p| p.is_dir()) {
            // Joining an empty rest would add a separator.
            Some(there) if there != Path::new(&self.path) => there.to_string_lossy().into_owned(),
            _ => self.path.clone(),
        }
    }
}

/// One Git command at a time, so that none sees the half of another.
static GIT: Mutex<()> = Mutex::new(());

fn command(folder: &Path) -> Command {
    // A real path on Windows starts with `\\?\`, which Git may not take.
    let plain = folder.to_str().and_then(|f| f.strip_prefix(r"\\?\"));
    let plain = plain.filter(|f| f.as_bytes().get(1) == Some(&b':'));
    let folder = plain.map_or(folder, Path::new);
    let mut git = Command::new("git");
    // The user's hooks and file watchers are for the user's own work.
    git.arg("-C").arg(folder).args([
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.safecrlf=false",
        "-c",
        "advice.addEmbeddedRepo=false",
    ]);
    for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"] {
        git.env_remove(name);
    }
    for role in ["AUTHOR", "COMMITTER"] {
        git.env(format!("GIT_{role}_NAME"), "Skanda");
        git.env(format!("GIT_{role}_EMAIL"), "skanda@localhost");
    }
    git.env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        git.creation_flags(CREATE_NO_WINDOW);
    }
    git
}

fn finish(mut git: Command) -> io::Result<Vec<u8>> {
    let Output {
        status,
        stdout,
        stderr,
    } = git.output()?;
    if status.success() {
        return Ok(stdout);
    }
    let said = String::from_utf8_lossy(&stderr);
    let line = said.lines().rfind(|l| !l.is_empty()).unwrap_or("no reason");
    Err(io::Error::other(format!("Git: {line}")))
}

fn git<S: AsRef<OsStr>>(folder: &Path, args: &[S]) -> io::Result<Vec<u8>> {
    let mut git = command(folder);
    git.args(args);
    finish(git)
}

fn line(bytes: Vec<u8>) -> io::Result<String> {
    let text = String::from_utf8(bytes).map_err(io::Error::other)?;
    Ok(text.trim_end_matches(['\r', '\n']).to_owned())
}

/// The top of the repository `folder` is in, under the name the user knows,
/// and the way from there to `folder`.
pub fn repository(folder: &str) -> Option<(String, String)> {
    let inside = line(git(Path::new(folder), &["rev-parse", "--show-prefix"]).ok()?).ok()?;
    let inside = inside.trim_end_matches('/').to_owned();
    let mut top = Path::new(folder);
    // Through a link that leads into a repository, the names differ.
    for part in inside.split('/').filter(|p| !p.is_empty()).rev() {
        if top.file_name() != Some(OsStr::new(part)) {
            let real = git(Path::new(folder), &["rev-parse", "--show-toplevel"]).ok()?;
            return Some((line(real).ok()?, inside));
        }
        top = top.parent()?;
    }
    Some((top.to_str()?.to_owned(), inside))
}

/// Those of `names` in `folder` that Git ignores. None outside a repository.
pub fn ignored(folder: &Path, names: &[&str]) -> HashSet<String> {
    let mut git = command(folder);
    git.args(["check-ignore", "-z", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let Ok(mut child) = git.spawn() else {
        return HashSet::new();
    };
    // With `./`, no name is taken for a pattern of Git's own.
    let asked: String = names.iter().map(|name| format!("./{name}\0")).collect();
    let mut to = child.stdin.take().expect("stdin is piped");
    // Apart, as Git answers before it has read everything.
    let writing = std::thread::spawn(move || to.write_all(asked.as_bytes()));
    let out = child
        .wait_with_output()
        .map(|o| o.stdout)
        .unwrap_or_default();
    let _ = writing.join();
    let out = String::from_utf8_lossy(&out);
    out.split('\0')
        .filter_map(|name| name.strip_prefix("./"))
        .map(str::to_owned)
        .collect()
}

/// Makes a copy of the last commit of `folder` in the new folder `parent`.
pub fn make(folder: &str, parent: &Path) -> io::Result<Copy> {
    let _one = GIT.lock().unwrap_or_else(PoisonError::into_inner);
    let top = Path::new(folder);
    let base = line(git(top, &["rev-parse", "--verify", "HEAD^{commit}"])?)?;
    fs::create_dir_all(parent)?;
    let path = parent.join(top.file_name().unwrap_or(OsStr::new("copy")));
    let made = git(
        top,
        &[
            OsStr::new("worktree"),
            OsStr::new("add"),
            OsStr::new("--detach"),
            path.as_os_str(),
            OsStr::new(&base),
        ],
    );
    let copy = Copy {
        folder: folder.to_owned(),
        path: path.to_string_lossy().into_owned(),
        base,
    };
    if let Err(e) = made {
        delete(&copy);
        return Err(e);
    }
    Ok(copy)
}

fn delete(copy: &Copy) {
    let (top, path) = (Path::new(&copy.folder), Path::new(&copy.path));
    let remove = ["worktree", "remove", "--force", "--force", &copy.path];
    if git(top, &remove).is_err() && path.exists() {
        let _ = fs::remove_dir_all(path);
        let _ = git(top, &["worktree", "prune"]);
    }
    // Only when nothing is left in it.
    if let Some(parent) = path.parent() {
        let _ = fs::remove_dir(parent);
    }
}

/// Deletes the copy with everything in it.
pub fn remove(copy: &Copy) {
    let _one = GIT.lock().unwrap_or_else(PoisonError::into_inner);
    delete(copy);
}

/// A file that differs between the base and the copy.
struct Change {
    path: String,
    old_mode: String,
    new_mode: String,
}

const NONE: &str = "000000";
const LINK: &str = "120000";
const REPOSITORY: &str = "160000";

/// The files of the copy as they are now, as a tree, whether or not the agent
/// has committed or staged them. Its own index is left alone.
fn snapshot(copy: &Copy) -> io::Result<String> {
    let path = Path::new(&copy.path);
    let index = line(git(path, &["rev-parse", "--git-path", "index"])?)?;
    let index = path.join(index);
    let mine = index.with_file_name("skanda-index");
    fs::copy(&index, &mine)?;
    // Git reads a file again that was written in the same second as the index,
    // since its time may hide a later edit. A newer index would be trusted.
    let written = fs::metadata(&index)?.modified()?;
    fs::File::options()
        .write(true)
        .open(&mine)?
        .set_modified(written)?;
    let with_mine = |args: &[&str]| {
        let mut git = command(path);
        git.args(args).env("GIT_INDEX_FILE", &mine);
        finish(git)
    };
    let tree = with_mine(&["add", "--all"]).and_then(|_| with_mine(&["write-tree"]));
    let _ = fs::remove_file(&mine);
    line(tree?)
}

fn changes(copy: &Copy, tree: &str) -> io::Result<Vec<Change>> {
    let args = [
        "diff-tree",
        "-r",
        "-z",
        "--raw",
        "--no-renames",
        &copy.base,
        tree,
    ];
    let out = String::from_utf8(git(Path::new(&copy.path), &args)?).map_err(io::Error::other)?;
    let mut parts = out.split('\0');
    let mut all = Vec::new();
    // `:100644 100755 <old> <new> M`, then the path.
    while let (Some(about), Some(path)) = (parts.next(), parts.next()) {
        let mut words = about.trim_start_matches(':').split(' ');
        let (Some(old), Some(new)) = (words.next(), words.next()) else {
            continue;
        };
        all.push(Change {
            path: path.to_owned(),
            old_mode: old.to_owned(),
            new_mode: new.to_owned(),
        });
    }
    Ok(all)
}

/// How many files the agent has changed.
pub fn count(copy: &Copy) -> io::Result<usize> {
    let _one = GIT.lock().unwrap_or_else(PoisonError::into_inner);
    Ok(changes(copy, &snapshot(copy)?)?.len())
}

/// What stands at a path.
#[derive(PartialEq, Clone)]
enum Thing {
    Nothing,
    File(Vec<u8>),
    Link(PathBuf),
    /// A folder, or something else that is no file.
    Other,
}

fn thing(path: &Path) -> io::Result<Thing> {
    let about = match fs::symlink_metadata(path) {
        Ok(about) => about,
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            return Ok(Thing::Nothing);
        }
        Err(e) => return Err(e),
    };
    if about.is_symlink() {
        Ok(Thing::Link(fs::read_link(path)?))
    } else if about.is_file() {
        Ok(Thing::File(fs::read(path)?))
    } else {
        Ok(Thing::Other)
    }
}

/// How a file was when the copy was made, as it would be on the disk.
fn before(copy: &Copy, change: &Change) -> io::Result<Thing> {
    let name = format!("{}:{}", copy.base, change.path);
    let read = |how| git(Path::new(&copy.path), &["cat-file", how, &name]);
    Ok(match change.old_mode.as_str() {
        NONE => Thing::Nothing,
        LINK => Thing::Link(String::from_utf8_lossy(&read("blob")?).into_owned().into()),
        REPOSITORY => Thing::Other,
        _ => Thing::File(read("--filters")?),
    })
}

/// What to do with one file of the real folder.
enum Step {
    Take,
    Delete,
    Write(Vec<u8>),
    /// Both sides changed it, and this is what can be done without a loss.
    Clash(Option<Box<Step>>),
    /// The version of the copy goes next to the one that is there.
    Beside,
}

/// Merges two versions of a text. `true` when both changed the same lines.
fn merge(dir: &Path, base: &[u8], here: &[u8], new: &[u8]) -> io::Result<Option<(Vec<u8>, bool)>> {
    let files = ["here", "base", "new"].map(|name| dir.join(name));
    for (file, text) in files.iter().zip([here, base, new]) {
        fs::write(file, text)?;
    }
    let mut git = command(dir);
    git.args(["merge-file", "-p", "-L", "this folder", "-L", "before"]);
    git.args(["-L", "separate copy"]).args(&files);
    let out = git.output()?;
    Ok(match out.status.code() {
        Some(0) => Some((out.stdout, false)),
        Some(1..=127) => Some((out.stdout, true)),
        // Not text.
        _ => None,
    })
}

fn step(scratch: &Path, old: &Thing, here: &Thing, new: &Thing) -> io::Result<Option<Step>> {
    if here == new {
        return Ok(None);
    }
    if here == old && *here != Thing::Other {
        return Ok(Some(match new {
            Thing::Nothing => Step::Delete,
            Thing::Other => Step::Clash(None),
            _ => Step::Take,
        }));
    }
    let nothing = Vec::new();
    let old = match old {
        Thing::File(text) => Some(text),
        Thing::Nothing => Some(&nothing),
        _ => None,
    };
    if let (Some(old), Thing::File(here), Thing::File(new)) = (old, here, new)
        && let Some((text, clash)) = merge(scratch, old, here, new)?
    {
        let write = Step::Write(text);
        return Ok(Some(if clash {
            Step::Clash(Some(Box::new(write)))
        } else {
            write
        }));
    }
    Ok(Some(Step::Clash(match (here, new) {
        (_, Thing::Nothing | Thing::Other) => None,
        (Thing::Nothing, _) => Some(Box::new(Step::Take)),
        _ => Some(Box::new(Step::Beside)),
    })))
}

/// No folder on the way to `path` may be a link: it could lead anywhere.
fn stays_inside(top: &Path, path: &str) -> bool {
    let mut at = top.to_owned();
    let folders = path.rsplit_once('/').map_or("", |(folders, _)| folders);
    folders.split('/').filter(|p| !p.is_empty()).all(|part| {
        at.push(part);
        fs::symlink_metadata(&at).map_or(true, |about| about.is_dir())
    })
}

fn free_name(path: &Path) -> PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    (1..)
        .map(|n| match n {
            1 => path.with_file_name(format!("{name}.from-copy")),
            n => path.with_file_name(format!("{name}.from-copy-{n}")),
        })
        .find(|p| fs::symlink_metadata(p).is_err())
        .unwrap()
}

/// Puts a whole file in place at once, so that it is never seen half written.
fn put(from: &Path, text: Option<&[u8]>, to: &Path) -> io::Result<()> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    let name = to.file_name().unwrap_or_default().to_string_lossy();
    let new = to.with_file_name(format!(".{name}.skanda-new"));
    let done = (|| {
        if fs::symlink_metadata(from)?.is_symlink() && text.is_none() {
            let target = fs::read_link(from)?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(target, &new)?;
            #[cfg(windows)]
            std::os::windows::fs::symlink_file(target, &new)?;
        } else {
            // With its permissions.
            fs::copy(from, &new)?;
            if let Some(text) = text {
                fs::write(&new, text)?;
            }
        }
        fs::rename(&new, to)
    })();
    if done.is_err() {
        let _ = fs::remove_file(&new);
    }
    done
}

fn apply(step: &Step, from: &Path, to: &Path, top: &Path) -> io::Result<()> {
    match step {
        Step::Take => put(from, None, to),
        Step::Write(text) => put(from, Some(text), to),
        Step::Beside => put(from, None, &free_name(to)),
        Step::Clash(Some(step)) => apply(step, from, to, top),
        Step::Clash(None) => Ok(()),
        Step::Delete => {
            fs::remove_file(to)?;
            // Git knows no empty folders.
            let above = to.ancestors().skip(1).take_while(|p| *p != top);
            above.map(fs::remove_dir).take_while(Result::is_ok).count();
            Ok(())
        }
    }
}

pub enum Kept {
    /// The commit both sides start from next time.
    Done(String),
    /// Nothing was changed: these files were changed in the folder too.
    Clashes(Vec<String>),
}

/// Brings the changes into the real folder, next to whatever was changed there.
/// Where both changed the same lines nothing at all happens, unless
/// `mark` allows both versions to be written with marks between them.
pub fn keep(copy: &Copy, mark: bool) -> io::Result<Kept> {
    let _one = GIT.lock().unwrap_or_else(PoisonError::into_inner);
    let (top, path) = (Path::new(&copy.folder), Path::new(&copy.path));
    if !top.is_dir() {
        return Err(io::Error::other("the folder is no longer there"));
    }
    let tree = snapshot(copy)?;
    let scratch = path.with_file_name("merge");
    fs::create_dir_all(&scratch)?;
    let plan = (|| {
        let mut plan = Vec::new();
        for change in changes(copy, &tree)? {
            let (from, to) = (path.join(&change.path), top.join(&change.path));
            let new = match change.new_mode.as_str() {
                NONE => Thing::Nothing,
                REPOSITORY => Thing::Other,
                _ => thing(&from)?,
            };
            let here = thing(&to)?;
            let step = if stays_inside(top, &change.path) {
                step(&scratch, &before(copy, &change)?, &here, &new)?
            } else {
                Some(Step::Clash(None))
            };
            // The same text, but now a program, say.
            let mode = change.old_mode != change.new_mode && matches!(new, Thing::File(_));
            if let Some(step) = step.or_else(|| mode.then_some(Step::Take)) {
                plan.push((change.path, step, here, from, to));
            }
        }
        Ok::<_, io::Error>(plan)
    })();
    let _ = fs::remove_dir_all(&scratch);
    let plan = plan?;
    let clashes: Vec<String> = plan
        .iter()
        .filter(|(_, step, ..)| matches!(step, Step::Clash(_)))
        .map(|(path, ..)| path.clone())
        .collect();
    if !clashes.is_empty() && !mark {
        return Ok(Kept::Clashes(clashes));
    }
    // Before the first change, so that a second try starts from the same place.
    let commit = ["commit-tree", &tree, "-p", &copy.base, "-m", "Kept changes"];
    let base = line(git(path, &commit)?)?;
    for (name, step, here, from, to) in &plan {
        // An editor may have saved it since it was read.
        if thing(to)? != *here {
            return Err(io::Error::other(format!(
                "{name} is being changed; try again"
            )));
        }
        apply(step, from, to, top)?;
    }
    // Keeps Git from throwing the base away. Seen in this copy only.
    let _ = git(path, &["update-ref", "refs/worktree/skanda", &base]);
    Ok(Kept::Done(base))
}

/// Takes the copy back to where both sides started. Files Git ignores stay.
pub fn reset(copy: &Copy) -> io::Result<()> {
    let _one = GIT.lock().unwrap_or_else(PoisonError::into_inner);
    let path = Path::new(&copy.path);
    git(path, &["reset", "--hard", "--quiet", &copy.base])?;
    git(path, &["clean", "-ffdq"])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Repo {
        dir: PathBuf,
        copy: Copy,
    }

    impl Repo {
        fn new(name: &str) -> Self {
            let id = std::process::id();
            let dir = std::env::temp_dir().join(format!("skanda-copy-{id}-{name}"));
            let _ = fs::remove_dir_all(&dir);
            let top = dir.join("app");
            fs::create_dir_all(top.join("src")).unwrap();
            for args in [&["init", "-q"][..], &["config", "core.autocrlf", "false"]] {
                git(&top, args).unwrap();
            }
            fs::write(top.join(".gitignore"), "ignored\n").unwrap();
            fs::write(top.join("text"), "1\n2\n3\n4\n5\n6\n7\n").unwrap();
            fs::write(top.join("src/gone"), "x").unwrap();
            fs::write(top.join("bytes"), [0, 1, 2]).unwrap();
            git(&top, &["add", "."]).unwrap();
            git(&top, &["commit", "-qm", "first"]).unwrap();
            let copy = make(top.to_str().unwrap(), &dir.join("copies/1")).unwrap();
            Self { dir, copy }
        }

        fn here(&self, name: &str, text: &str) {
            fs::write(Path::new(&self.copy.folder).join(name), text).unwrap();
        }

        fn there(&self, name: &str, text: &str) {
            fs::write(Path::new(&self.copy.path).join(name), text).unwrap();
        }

        fn read(&self, name: &str) -> Option<String> {
            fs::read_to_string(Path::new(&self.copy.folder).join(name)).ok()
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn changes_are_kept_next_to_those_of_the_folder() {
        let mut r = Repo::new("keep");
        assert_eq!(count(&r.copy).unwrap(), 0);
        r.here("text", "one\n2\n3\n4\n5\n6\n7\n");
        r.here("mine", "mine");
        r.there("text", "1\n2\n3\n4\n5\n6\nseven\n");
        r.there("new ü", "new");
        r.there("ignored", "x");
        fs::remove_file(Path::new(&r.copy.path).join("src/gone")).unwrap();
        // Whether the agent commits makes no difference.
        git(Path::new(&r.copy.path), &["commit", "-qam", "work"]).unwrap();
        assert_eq!(count(&r.copy).unwrap(), 3);
        let Kept::Done(base) = keep(&r.copy, false).unwrap() else {
            panic!("clash");
        };
        assert_eq!(r.read("text").unwrap(), "one\n2\n3\n4\n5\n6\nseven\n");
        assert_eq!(r.read("new ü").unwrap(), "new");
        assert_eq!(r.read("mine").unwrap(), "mine");
        assert_eq!(r.read("ignored"), None);
        assert!(!Path::new(&r.copy.folder).join("src").exists());
        // Nothing was staged or committed for the user.
        let staged = git(
            Path::new(&r.copy.folder),
            &["diff", "--cached", "--name-only"],
        );
        assert!(staged.unwrap().is_empty());
        // The next round starts from here.
        r.copy.base = base;
        assert_eq!(count(&r.copy).unwrap(), 0);
        r.there("text", "1\n2\n3\nfour\n5\n6\nseven\n");
        assert!(matches!(keep(&r.copy, false).unwrap(), Kept::Done(_)));
        assert_eq!(r.read("text").unwrap(), "one\n2\n3\nfour\n5\n6\nseven\n");
        remove(&r.copy);
        assert!(!r.dir.join("copies/1").exists());
        let list = git(Path::new(&r.copy.folder), &["worktree", "list"]).unwrap();
        assert_eq!(String::from_utf8(list).unwrap().lines().count(), 1);
    }

    #[test]
    fn an_edit_in_the_second_the_copy_was_made_is_seen_later() {
        let r = Repo::new("second");
        // As long as before, so that only its time could tell.
        r.there("src/gone", "y");
        std::thread::sleep(std::time::Duration::from_millis(1100));
        assert_eq!(count(&r.copy).unwrap(), 1);
        assert!(matches!(keep(&r.copy, false).unwrap(), Kept::Done(_)));
        assert_eq!(r.read("src/gone").unwrap(), "y");
    }

    #[test]
    fn a_clash_changes_nothing_until_it_is_allowed() {
        let r = Repo::new("clash");
        r.here("text", "here\n2\n3\n4\n5\n6\n7\n");
        r.here("bytes", "\0here");
        r.here("src/gone", "still used");
        r.there("text", "there\n2\n3\n4\n5\n6\n7\n");
        r.there("bytes", "\0there");
        r.there("other", "fine");
        fs::remove_file(Path::new(&r.copy.path).join("src/gone")).unwrap();
        let Kept::Clashes(files) = keep(&r.copy, false).unwrap() else {
            panic!("kept");
        };
        assert_eq!(files, ["bytes", "src/gone", "text"]);
        assert_eq!(r.read("other"), None);
        assert_eq!(r.read("text").unwrap(), "here\n2\n3\n4\n5\n6\n7\n");
        assert!(matches!(keep(&r.copy, true).unwrap(), Kept::Done(_)));
        let text = r.read("text").unwrap();
        assert!(text.contains("<<<<<<< this folder\nhere\n"), "{text}");
        assert!(text.contains("there\n>>>>>>> separate copy\n"), "{text}");
        assert_eq!(r.read("bytes").unwrap(), "\0here");
        assert_eq!(r.read("bytes.from-copy").unwrap(), "\0there");
        assert_eq!(r.read("src/gone").unwrap(), "still used");
        assert_eq!(r.read("other").unwrap(), "fine");
    }

    #[test]
    fn a_reset_copy_is_as_it_was() {
        let r = Repo::new("reset");
        r.there("text", "x");
        r.there("new", "x");
        git(Path::new(&r.copy.path), &["add", "."]).unwrap();
        reset(&r.copy).unwrap();
        assert_eq!(count(&r.copy).unwrap(), 0);
    }

    #[test]
    fn a_folder_knows_its_repository() {
        let r = Repo::new("top");
        let top = &r.copy.folder;
        assert_eq!(repository(top), Some((top.clone(), String::new())));
        let src = Path::new(top).join("src");
        let inside = repository(src.to_str().unwrap()).unwrap();
        assert_eq!(inside, (top.clone(), "src".into()));
        assert_eq!(repository(r.dir.to_str().unwrap()), None);
    }

    #[cfg(unix)]
    #[test]
    fn links_and_permissions_come_along_but_lead_nowhere_else() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let r = Repo::new("links");
        let there = Path::new(&r.copy.path);
        symlink("text", there.join("link")).unwrap();
        fs::set_permissions(there.join("text"), fs::Permissions::from_mode(0o755)).unwrap();
        // The folder now has a link where the copy has a folder.
        let outside = r.dir.join("outside");
        fs::create_dir(&outside).unwrap();
        fs::remove_dir_all(Path::new(&r.copy.folder).join("src")).unwrap();
        symlink(&outside, Path::new(&r.copy.folder).join("src")).unwrap();
        r.there("src/new", "x");
        let Kept::Clashes(files) = keep(&r.copy, false).unwrap() else {
            panic!("kept");
        };
        assert_eq!(files, ["src/new"]);
        assert!(matches!(keep(&r.copy, true).unwrap(), Kept::Done(_)));
        assert!(fs::read_dir(&outside).unwrap().next().is_none());
        let here = Path::new(&r.copy.folder);
        assert_eq!(fs::read_link(here.join("link")).unwrap(), Path::new("text"));
        let mode = fs::metadata(here.join("text"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o111, 0o111);
    }
}

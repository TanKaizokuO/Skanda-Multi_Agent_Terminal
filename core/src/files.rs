//! Listing, reading and saving the files that a window shows. A window reaches
//! only the folders it is given here, by their real places on disk: a link that
//! leads out of one is refused. A save never goes over a file that has changed.
//!
//! Everything here waits for the disk, so it runs without the lock of the hub.

use crate::copy;
use crate::desktop::base64;
use crate::proto::Error;
use serde_json::{Value, json};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::UNIX_EPOCH;

/// A larger file is not opened.
const LIMIT: u64 = 5 << 20;
/// Text that is longer than this as JSON would not fit in a frame.
const ENCODED: usize = 7 << 20;
/// The most of a file that is sent as one piece: terminals wait behind it.
const PIECE: u64 = 1 << 20;
/// No piece is read beyond this place in a file.
const PIECES: u64 = 100 << 20;
/// The most entries of one folder that are sent.
const MOST: usize = 2_000;

/// One save at a time, so that two windows cannot both pass the check.
static SAVING: Mutex<()> = Mutex::new(());

fn refused(why: &str) -> Error {
    Error::new("refused", why)
}

fn failed(e: io::Error) -> Error {
    match e.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => {
            Error::new("not_found", "this file is not there any more")
        }
        _ => Error::new("failed", e.to_string()),
    }
}

/// The real place of `root`, when it is inside one of `folders`.
fn top(folders: &[String], root: &str) -> Result<PathBuf, Error> {
    if !Path::new(root).is_absolute() {
        return Err(Error::invalid("root must be an absolute path"));
    }
    let real = fs::canonicalize(root).map_err(failed)?;
    let mut all = folders.iter().filter_map(|f| fs::canonicalize(f).ok());
    if !all.any(|f| real.starts_with(f)) {
        return Err(refused("no open chat or pinned folder holds this folder"));
    }
    Ok(real)
}

/// The real place of `path`, which has to stay inside `top` with every link
/// followed. A file that is not there yet has the real place of its folder.
fn inside(top: &Path, path: &str) -> Result<PathBuf, Error> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(Error::invalid("path must be an absolute path"));
    }
    let real = match fs::canonicalize(path) {
        Ok(real) => real,
        // A link that leads nowhere is not a new file.
        Err(e) if fs::symlink_metadata(path).is_ok() => return Err(failed(e)),
        Err(e) => {
            let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
                return Err(failed(e));
            };
            fs::canonicalize(parent).map_err(failed)?.join(name)
        }
    };
    if !real.starts_with(top) {
        return Err(refused("this leads out of the folder"));
    }
    Ok(real)
}

/// The time and size of what stands there, which change when it does.
fn version(about: &Metadata) -> String {
    let time = about.modified().ok();
    let time = time.and_then(|t| t.duration_since(UNIX_EPOCH).ok());
    // A file put in place of another one is another file, whatever its time.
    #[cfg(unix)]
    let number = std::os::unix::fs::MetadataExt::ino(about);
    #[cfg(not(unix))]
    let number = 0;
    let time = time.map_or(0, |t| t.as_nanos());
    format!("{time}:{}:{number}", about.len())
}

/// The entries of one folder: folders first, then by name. Only the version
/// when `known` is still right.
fn list(dir: &Path, known: Option<&str>) -> Result<Value, Error> {
    let version = version(&fs::metadata(dir).map_err(failed)?);
    if known == Some(&version) {
        return Ok(json!({ "version": version }));
    }
    let mut all = Vec::new();
    for entry in fs::read_dir(dir).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        // One whose name is not text cannot be asked for.
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let folder = match entry.file_type() {
            Ok(kind) if kind.is_symlink() => fs::metadata(entry.path()).is_ok_and(|m| m.is_dir()),
            kind => kind.is_ok_and(|k| k.is_dir()),
        };
        all.push((!folder, name.to_lowercase(), name));
    }
    all.sort_unstable();
    let more = all.len().saturating_sub(MOST);
    all.truncate(MOST);
    let names: Vec<&str> = all.iter().map(|(_, _, name)| name.as_str()).collect();
    let ignored = copy::ignored(dir, &names);
    let entries: Vec<Value> = all
        .iter()
        .map(|(file, _, name)| {
            let ignored = name == ".git" || ignored.contains(name);
            json!({ "name": name, "dir": !file, "ignored": ignored })
        })
        .collect();
    Ok(json!({ "version": version, "entries": entries, "more": more }))
}

/// Opens a file to read it, with what is known about it. Nothing but a real
/// file is opened.
fn opened(path: &Path) -> Result<(File, Metadata), Error> {
    let mut options = OpenOptions::new();
    options.read(true);
    // A pipe would keep the open waiting for a writer.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NONBLOCK);
    let there = fs::metadata(path).map_err(failed)?;
    if !there.is_file() {
        return Err(refused("this is not a file"));
    }
    let file = options.open(path).map_err(failed)?;
    let about = file.metadata().map_err(failed)?;
    if !about.is_file() {
        return Err(refused("this is not a file"));
    }
    Ok((file, about))
}

/// The text of a file. Only its version when `known` is still right.
fn read(path: &Path, known: Option<&str>) -> Result<Value, Error> {
    let (file, about) = opened(path)?;
    // Taken before the text is read, so that a change meanwhile is seen next time.
    let version = version(&about);
    if known == Some(&version) {
        return Ok(json!({ "version": version }));
    }
    let too_large = || Error::new("too_large", "files above 5 MiB are not opened");
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(failed)?;
    if bytes.len() as u64 > LIMIT {
        return Err(too_large());
    }
    let binary = || Error::new("binary", "this is not a text file");
    if bytes.contains(&0) {
        return Err(binary());
    }
    let text = String::from_utf8(bytes).map_err(|_| binary())?;
    let text = Value::String(text);
    if text.to_string().len() > ENCODED {
        return Err(too_large());
    }
    Ok(json!({ "version": version, "text": text }))
}

/// The bytes of a file from `offset` on, at most `length` and none past its end,
/// with the size of the whole. Only its version when `known` is still right.
fn piece(path: &Path, known: Option<&str>, offset: u64, length: u64) -> Result<Value, Error> {
    if length == 0 || length > PIECE {
        return Err(Error::invalid("length must be from 1 to 1 MiB"));
    }
    if offset > PIECES - length {
        return Err(Error::new(
            "too_large",
            "files above 100 MiB are not opened",
        ));
    }
    let (mut file, about) = opened(path)?;
    // As above: pieces of two versions are never taken for one file.
    let version = version(&about);
    if known == Some(&version) {
        return Ok(json!({ "version": version }));
    }
    let mut bytes = Vec::new();
    file.seek(SeekFrom::Start(offset)).map_err(failed)?;
    file.take(length).read_to_end(&mut bytes).map_err(failed)?;
    Ok(json!({ "version": version, "size": about.len(), "data": base64(&bytes) }))
}

/// What is at `path` now, when it may be saved over.
fn standing(path: &Path) -> Result<Option<Metadata>, Error> {
    match fs::metadata(path) {
        Ok(about) if !about.is_file() => Err(refused("this is not a file")),
        Ok(about) => Ok(Some(about)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(failed(e)),
    }
}

/// Saves `text`, if the file is still at the `expected` version; `None` expects
/// none there. The new file is put in place whole, with the old permissions.
fn write(path: &Path, text: &str, expected: Option<&str>) -> Result<Value, Error> {
    let _one = SAVING.lock().unwrap_or_else(PoisonError::into_inner);
    let unchanged = || {
        let now = standing(path)?;
        if now.as_ref().map(version).as_deref() != expected {
            return Err(Error::new("changed", "the file has changed on disk"));
        }
        Ok(now)
    };
    let old = unchanged()?;
    // A new file in its place would get around what the user has set.
    if old.as_ref().is_some_and(|m| m.permissions().readonly()) {
        return Err(refused("this file is read-only"));
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let name: String = name.chars().take(60).collect();
    let new = path.with_file_name(format!(".{name}.{}.skanda-new", std::process::id()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    // Nobody else reads it before it has the permissions of the old one.
    #[cfg(unix)]
    if old.is_some() {
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    }
    let saved = (|| {
        let mut file: File = options.open(&new).map_err(failed)?;
        file.write_all(text.as_bytes()).map_err(failed)?;
        if let Some(old) = &old {
            file.set_permissions(old.permissions()).map_err(failed)?;
        }
        file.sync_all().map_err(failed)?;
        let version = version(&file.metadata().map_err(failed)?);
        drop(file);
        // Writing took a while, and another program may have saved meanwhile.
        unchanged()?;
        fs::rename(&new, path).map_err(failed)?;
        Ok(json!({ "version": version }))
    })();
    if saved.is_err() {
        let _ = fs::remove_file(&new);
    }
    saved
}

/// `files.list`, `files.read`, `files.where` and `files.write`, for a window that may see `folders`.
pub fn call(folders: &[String], method: &str, p: &Value) -> Result<Value, Error> {
    let text = |name: &str| {
        p[name]
            .as_str()
            .ok_or_else(|| Error::invalid(format!("{name} must be a string")))
    };
    let path = inside(&top(folders, text("root")?)?, text("path")?)?;
    match method {
        "files.list" => list(&path, p["known"].as_str()),
        "files.read" if p["offset"].is_null() && p["length"].is_null() => {
            read(&path, p["known"].as_str())
        }
        "files.read" => {
            let number = |name: &str| {
                p[name]
                    .as_u64()
                    .ok_or_else(|| Error::invalid(format!("{name} must be a whole number")))
            };
            let (offset, length) = (number("offset")?, number("length")?);
            piece(&path, p["known"].as_str(), offset, length)
        }
        // For a program that is to open it: what stands there, not a link to it.
        "files.where" => match standing(&path)? {
            Some(_) => {
                Ok(json!({ "path": path.to_str().ok_or_else(|| refused("its name is not text"))? }))
            }
            None => Err(failed(io::ErrorKind::NotFound.into())),
        },
        _ => {
            let version = match &p["version"] {
                Value::Null => None,
                _ => Some(text("version")?),
            };
            write(&path, text("text")?, version)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);

    impl Dir {
        fn new(name: &str) -> Self {
            let id = std::process::id();
            let dir = std::env::temp_dir().join(format!("skanda-files-{id}-{name}"));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(dir.join("app/src")).unwrap();
            fs::create_dir_all(dir.join("outside")).unwrap();
            fs::write(dir.join("app/notes.md"), "one\r\ntwo\n").unwrap();
            fs::write(dir.join("outside/secret"), "secret").unwrap();
            Self(dir)
        }

        fn path(&self, name: &str) -> String {
            self.0.join(name).to_str().unwrap().to_owned()
        }

        /// A request of a window whose chat is in `app`.
        fn call(&self, method: &str, mut p: Value) -> Result<Value, &'static str> {
            let name = p["path"].as_str().unwrap().to_owned();
            p["path"] = self.path(&name).into();
            if p["root"].is_null() {
                p["root"] = self.path("app").into();
            }
            call(&[self.path("app")], method, &p).map_err(|e| e.code)
        }

        fn read(&self, name: &str) -> Result<Value, &'static str> {
            self.call("files.read", json!({ "path": name }))
        }

        fn save(&self, name: &str, text: &str, version: &Value) -> Result<Value, &'static str> {
            let p = json!({ "path": name, "text": text, "version": version });
            self.call("files.write", p)
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_save_goes_only_over_the_file_that_was_read() {
        let dir = Dir::new("save");
        let first = dir.read("app/notes.md").unwrap();
        assert_eq!(first["text"], "one\r\ntwo\n", "line endings are kept");
        let known = json!({ "path": "app/notes.md", "known": first["version"] });
        assert_eq!(
            dir.call("files.read", known.clone()).unwrap(),
            json!({ "version": first["version"] })
        );
        let second = dir
            .save("app/notes.md", "mine\n", &first["version"])
            .unwrap();
        assert_eq!(dir.read("app/notes.md").unwrap()["text"], "mine\n");
        assert_eq!(
            second["version"],
            dir.read("app/notes.md").unwrap()["version"]
        );

        // An agent saves. The window still has the version from before.
        fs::write(dir.0.join("app/notes.md"), "theirs\n").unwrap();
        assert_eq!(
            dir.save("app/notes.md", "mine again", &second["version"]),
            Err("changed")
        );
        assert_eq!(
            fs::read_to_string(dir.0.join("app/notes.md")).unwrap(),
            "theirs\n"
        );
        assert_eq!(dir.call("files.read", known).unwrap()["text"], "theirs\n");

        // Deleted: only a save that expects nothing there brings it back.
        fs::remove_file(dir.0.join("app/notes.md")).unwrap();
        assert_eq!(dir.read("app/notes.md"), Err("not_found"));
        assert_eq!(
            dir.save("app/notes.md", "back", &second["version"]),
            Err("changed")
        );
        dir.save("app/notes.md", "back", &Value::Null).unwrap();
        assert_eq!(
            dir.save("app/notes.md", "twice", &Value::Null),
            Err("changed")
        );
        let left: Vec<_> = fs::read_dir(dir.0.join("app"))
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert!(!left.iter().any(|n| n.contains("skanda")), "{left:?}");
    }

    #[test]
    fn nothing_outside_the_folder_is_reached() {
        let dir = Dir::new("outside");
        assert_eq!(dir.read("app/../outside/secret"), Err("refused"));
        assert_eq!(dir.read("outside/secret"), Err("refused"));
        assert_eq!(
            dir.save("app/../outside/new", "x", &Value::Null),
            Err("refused")
        );
        // A root that no chat holds.
        let other = json!({ "root": dir.path("outside"), "path": "outside/secret" });
        assert_eq!(dir.call("files.read", other), Err("refused"));
        let above = json!({ "root": dir.0.to_str().unwrap(), "path": "outside/secret" });
        assert_eq!(dir.call("files.read", above), Err("refused"));
        // A folder inside an open one can be the root.
        fs::write(dir.0.join("app/src/a"), "a").unwrap();
        let inner = json!({ "root": dir.path("app/src"), "path": "app/src/a" });
        assert_eq!(dir.call("files.read", inner).unwrap()["text"], "a");
        let up = json!({ "root": dir.path("app/src"), "path": "app/notes.md" });
        assert_eq!(dir.call("files.read", up), Err("refused"));
        let relative = json!({ "root": dir.path("app"), "path": "notes.md" });
        assert_eq!(
            call(&[dir.path("app")], "files.read", &relative).map_err(|e| e.code),
            Err("invalid_params")
        );
    }

    #[cfg(unix)]
    #[test]
    fn links_are_followed_to_where_they_lead() {
        use std::os::unix::fs::symlink;
        let dir = Dir::new("links");
        let app = dir.0.join("app");
        symlink(dir.0.join("outside/secret"), app.join("out")).unwrap();
        symlink(dir.0.join("outside"), app.join("away")).unwrap();
        symlink(dir.0.join("outside/none"), app.join("nowhere")).unwrap();
        symlink("notes.md", app.join("near")).unwrap();
        assert_eq!(dir.read("app/out"), Err("refused"));
        assert_eq!(dir.read("app/away/secret"), Err("refused"));
        assert_eq!(dir.save("app/away/new", "x", &Value::Null), Err("refused"));
        assert_eq!(dir.save("app/nowhere", "x", &Value::Null), Err("not_found"));
        assert!(!dir.0.join("outside/none").exists());
        // A link as the root does not widen what is open.
        let through = json!({ "root": dir.path("app/away"), "path": "app/away/secret" });
        assert_eq!(dir.call("files.read", through), Err("refused"));
        // One that stays inside is followed, and stays a link.
        let near = dir.read("app/near").unwrap();
        dir.save("app/near", "through", &near["version"]).unwrap();
        assert_eq!(fs::read_to_string(app.join("notes.md")).unwrap(), "through");
        assert!(fs::symlink_metadata(app.join("near")).unwrap().is_symlink());
        // A folder that is open under a link's name.
        symlink(&app, dir.0.join("alias")).unwrap();
        let alias = json!({ "root": dir.path("alias"), "path": "alias/notes.md" });
        assert_eq!(dir.call("files.read", alias).unwrap()["text"], "through");
    }

    #[cfg(unix)]
    #[test]
    fn permissions_are_kept_and_special_files_left_alone() {
        use std::os::unix::fs::PermissionsExt;
        let dir = Dir::new("special");
        let app = dir.0.join("app");
        let script = app.join("run.sh");
        fs::write(&script, "a").unwrap();
        let mode = |m| fs::set_permissions(&script, fs::Permissions::from_mode(m)).unwrap();
        mode(0o755);
        let read = dir.read("app/run.sh").unwrap();
        dir.save("app/run.sh", "b", &read["version"]).unwrap();
        let now = fs::metadata(&script).unwrap().permissions().mode();
        assert_eq!(now & 0o777, 0o755);
        mode(0o444);
        let read = dir.read("app/run.sh").unwrap();
        assert_eq!(
            dir.save("app/run.sh", "c", &read["version"]),
            Err("refused")
        );

        let pipe = std::process::Command::new("mkfifo")
            .arg(app.join("pipe"))
            .status();
        assert!(pipe.unwrap().success());
        assert_eq!(dir.read("app/pipe"), Err("refused"));
        assert_eq!(dir.save("app/pipe", "x", &Value::Null), Err("refused"));
        let _socket = std::os::unix::net::UnixListener::bind(app.join("sock")).unwrap();
        assert_eq!(dir.read("app/sock"), Err("refused"));
        assert_eq!(dir.read("app/src"), Err("refused"));
    }

    #[test]
    fn binary_and_large_files_are_not_opened() {
        let dir = Dir::new("binary");
        let app = dir.0.join("app");
        fs::write(app.join("zero"), b"a\0b").unwrap();
        fs::write(app.join("latin"), b"caf\xe9").unwrap();
        fs::write(app.join("large"), vec![b'a'; LIMIT as usize + 1]).unwrap();
        fs::write(app.join("most"), vec![b'a'; LIMIT as usize]).unwrap();
        // Small on disk, and too long for a frame once it is written as JSON.
        fs::write(app.join("escapes"), vec![1; 2 << 20]).unwrap();
        assert_eq!(dir.read("app/zero"), Err("binary"));
        assert_eq!(dir.read("app/latin"), Err("binary"));
        assert_eq!(dir.read("app/large"), Err("too_large"));
        assert_eq!(dir.read("app/escapes"), Err("too_large"));
        assert!(dir.read("app/most").is_ok());
    }

    #[test]
    fn a_file_is_read_in_pieces_of_one_version() {
        let dir = Dir::new("pieces");
        let bytes: Vec<u8> = (0..(5 << 18) + 7).map(|i| (i * 7 % 251) as u8).collect();
        let at = dir.0.join("app/picture");
        fs::write(&at, &bytes).unwrap();
        let ask = |offset: u64, length: u64| {
            let p = json!({ "path": "app/picture", "offset": offset, "length": length });
            dir.call("files.read", p)
        };
        // Binary, which is refused as text.
        assert_eq!(dir.read("app/picture"), Err("binary"));
        let (one, two) = (ask(0, PIECE).unwrap(), ask(PIECE, PIECE).unwrap());
        assert_eq!(one["size"], bytes.len());
        assert_eq!(one["data"], base64(&bytes[..PIECE as usize]));
        assert_eq!(two["data"], base64(&bytes[PIECE as usize..]));
        assert_eq!(one["version"], two["version"]);
        assert_eq!(ask(3, 5).unwrap()["data"], base64(&bytes[3..8]));
        // At the end and past it there is nothing, and that is no error.
        for offset in [bytes.len() as u64, 50 << 20] {
            let past = ask(offset, 10).unwrap();
            assert_eq!((&past["data"], &past["size"]), (&json!(""), &one["size"]));
        }
        let known =
            json!({ "path": "app/picture", "offset": 0, "length": 9, "known": one["version"] });
        assert_eq!(
            dir.call("files.read", known.clone()).unwrap(),
            json!({ "version": one["version"] })
        );
        // Another program saves between two pieces.
        fs::write(&at, &bytes[1..]).unwrap();
        assert_ne!(ask(PIECE, PIECE).unwrap()["version"], one["version"]);
        let new = dir.call("files.read", known).unwrap();
        assert_eq!(new["data"], base64(&bytes[1..10]));
    }

    #[test]
    fn pieces_have_limits_and_stay_in_the_folder() {
        let dir = Dir::new("limits");
        let ask = |path: &str, offset: Value, length: Value| {
            let p = json!({ "path": path, "offset": offset, "length": length });
            dir.call("files.read", p).map(|_| ())
        };
        let bad = Err("invalid_params");
        assert_eq!(ask("app/notes.md", 0.into(), 0.into()), bad);
        assert_eq!(ask("app/notes.md", 0.into(), (PIECE + 1).into()), bad);
        assert_eq!(ask("app/notes.md", (-1).into(), 9.into()), bad);
        assert_eq!(ask("app/notes.md", 0.into(), Value::Null), bad);
        assert_eq!(ask("app/notes.md", Value::Null, 9.into()), bad);
        let last = PIECES - PIECE;
        assert_eq!(ask("app/notes.md", last.into(), PIECE.into()), Ok(()));
        let beyond = ask("app/notes.md", (last + 1).into(), PIECE.into());
        assert_eq!(beyond, Err("too_large"));
        assert_eq!(
            ask("app/notes.md", u64::MAX.into(), 1.into()),
            Err("too_large")
        );
        assert_eq!(
            ask("app/../outside/secret", 0.into(), 9.into()),
            Err("refused")
        );
        assert_eq!(ask("app/src", 0.into(), 9.into()), Err("refused"));
        assert_eq!(ask("app/none", 0.into(), 9.into()), Err("not_found"));
    }

    #[test]
    fn the_real_place_of_a_file_is_told() {
        let dir = Dir::new("where");
        let place = |path: &str| dir.call("files.where", json!({ "path": path }));
        let real = fs::canonicalize(dir.0.join("app/notes.md")).unwrap();
        let told = place("app/src/../notes.md").unwrap();
        assert_eq!(told["path"], real.to_str().unwrap());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("notes.md", dir.0.join("app/page.html")).unwrap();
            assert_eq!(place("app/page.html").unwrap(), told);
            std::os::unix::fs::symlink("../outside/secret", dir.0.join("app/out.html")).unwrap();
            assert_eq!(place("app/out.html"), Err("refused"));
        }
        assert_eq!(place("app/src"), Err("refused"));
        assert_eq!(place("app/none.html"), Err("not_found"));
        assert_eq!(place("outside/secret"), Err("refused"));
    }

    #[test]
    fn a_folder_is_listed_with_what_git_ignores() {
        let dir = Dir::new("list");
        let app = dir.0.join("app");
        let git = std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&app)
            .status();
        assert!(git.unwrap().success());
        fs::write(app.join(".gitignore"), "target/\n*.log\n").unwrap();
        fs::write(app.join("Zed.rs"), "").unwrap();
        fs::write(app.join("a.log"), "").unwrap();
        // A pattern to Git, if it were not asked with care. Windows has no `:` in names.
        let odd = if cfg!(windows) { "[x]" } else { ":(x)" };
        fs::write(app.join(odd), "").unwrap();
        fs::create_dir(app.join("target")).unwrap();
        let list = dir.call("files.list", json!({ "path": "app" })).unwrap();
        let seen: Vec<(&str, bool, bool)> = list["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| {
                let flag = |name: &str| e[name].as_bool().unwrap();
                (e["name"].as_str().unwrap(), flag("dir"), flag("ignored"))
            })
            .collect();
        assert_eq!(
            seen,
            [
                (".git", true, true),
                ("src", true, false),
                ("target", true, true),
                (".gitignore", false, false),
                (odd, false, false),
                ("a.log", false, true),
                ("notes.md", false, false),
                ("Zed.rs", false, false),
            ]
        );
        let again = json!({ "path": "app", "known": list["version"] });
        assert_eq!(
            dir.call("files.list", again).unwrap(),
            json!({ "version": list["version"] })
        );
    }
}

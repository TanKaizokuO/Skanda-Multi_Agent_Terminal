//! SQLite: settings, pins, joined folders, open chats, history and commands. No output is stored.

use crate::copy::Copy;
use crate::rules::Join;
use crate::tools::Permit;
use rusqlite::{Connection, OptionalExtension, Result, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

/// What else is known of a chat. Kept as JSON, so that it can grow.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct More {
    /// The agent whose conversation can be brought back.
    pub agent: Option<String>,
    pub session: Option<String>,
    /// That agent has not been left.
    pub live: bool,
    /// The first folder an agent worked in. The chat stays with it.
    pub home: Option<String>,
    /// Its place among the open chats.
    pub place: u32,
    /// The separate copy its agent works in.
    pub copy: Option<Copy>,
    /// What the user answered about each group of tools, by its id.
    pub tools: BTreeMap<String, Permit>,
}

/// An open chat, or a closed one in the history.
#[derive(Debug, Clone)]
pub struct Record {
    pub key: String,
    pub title: String,
    pub title_set: bool,
    /// Where it is now (open) or where it was closed (history).
    pub folder: String,
    pub created_at: i64,
    /// Last use (open) or time of closing (history).
    pub at: i64,
    pub more: More,
}

impl Record {
    /// The folder this chat belongs to.
    pub fn home(&self) -> &str {
        self.more.home.as_deref().unwrap_or(&self.folder)
    }
}

pub struct Store {
    db: Connection,
}

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pins (position INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS joined (position INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, host TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chats (key TEXT PRIMARY KEY, title TEXT NOT NULL, title_set INTEGER NOT NULL,
  folder TEXT NOT NULL, touched INTEGER NOT NULL, created_at INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS history (key TEXT PRIMARY KEY, title TEXT NOT NULL, title_set INTEGER NOT NULL,
  folder TEXT NOT NULL, created_at INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS commands (chat_key TEXT NOT NULL, folder TEXT NOT NULL, at INTEGER NOT NULL,
  command TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS commands_chat ON commands (chat_key);
CREATE TABLE IF NOT EXISTS more (key TEXT PRIMARY KEY, data TEXT NOT NULL);
PRAGMA user_version = 1;
";

const COLUMNS: &str =
    "key, title, title_set, folder, created_at, at, (SELECT data FROM more WHERE more.key = c.key)";

fn record(row: &rusqlite::Row) -> Result<Record> {
    Ok(Record {
        key: row.get(0)?,
        title: row.get(1)?,
        title_set: row.get(2)?,
        folder: row.get(3)?,
        created_at: row.get(4)?,
        at: row.get(5)?,
        more: row
            .get::<_, Option<String>>(6)?
            .and_then(|data| serde_json::from_str(&data).ok())
            .unwrap_or_default(),
    })
}

impl Store {
    /// The caller creates `file` first, with its permissions.
    pub fn open(file: &Path) -> Result<Self> {
        let db = Connection::open(file)?;
        db.execute_batch(SCHEMA)?;
        Ok(Self { db })
    }

    /// Random text for chat keys (a version 4 UUID) and shell nonces.
    pub fn uuid(&self) -> Result<String> {
        self.db.query_row(
            "SELECT lower(format('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)),
             substr(hex(randomblob(2)), 2), substr('89AB', 1 + (random() & 3), 1),
             substr(hex(randomblob(2)), 2), hex(randomblob(6))))",
            [],
            |r| r.get(0),
        )
    }

    pub fn main_folder(&self) -> Result<Option<String>> {
        self.db
            .query_row(
                "SELECT value FROM settings WHERE name = 'main_folder'",
                [],
                |r| r.get(0),
            )
            .optional()
    }

    pub fn set_main_folder(&self, path: &str) -> Result<()> {
        self.db.execute(
            "INSERT OR REPLACE INTO settings VALUES ('main_folder', ?1)",
            [path],
        )?;
        Ok(())
    }

    /// The switch of a group of tools, once the user has touched it.
    pub fn tools_on(&self, group: &str) -> Result<Option<bool>> {
        self.db
            .query_row(
                "SELECT value = 'on' FROM settings WHERE name = 'tools.' || ?1",
                [group],
                |r| r.get(0),
            )
            .optional()
    }

    pub fn set_tools_on(&self, group: &str, on: bool) -> Result<()> {
        self.db.execute(
            "INSERT OR REPLACE INTO settings VALUES ('tools.' || ?1, ?2)",
            [group, if on { "on" } else { "off" }],
        )?;
        Ok(())
    }

    /// When the computer is kept from sleeping, by name.
    pub fn awake(&self) -> Result<Option<String>> {
        self.db
            .query_row("SELECT value FROM settings WHERE name = 'awake'", [], |r| {
                r.get(0)
            })
            .optional()
    }

    pub fn set_awake(&self, mode: &str) -> Result<()> {
        self.db.execute(
            "INSERT OR REPLACE INTO settings VALUES ('awake', ?1)",
            [mode],
        )?;
        Ok(())
    }

    pub fn pins(&self) -> Result<Vec<String>> {
        let mut q = self.db.prepare("SELECT path FROM pins ORDER BY position")?;
        q.query_map([], |r| r.get(0))?.collect()
    }

    pub fn set_pins(&mut self, pins: &[String]) -> Result<()> {
        let tx = self.db.transaction()?;
        tx.execute("DELETE FROM pins", [])?;
        for (i, path) in pins.iter().enumerate() {
            tx.execute("INSERT INTO pins VALUES (?1, ?2)", params![i as i64, path])?;
        }
        tx.commit()
    }

    pub fn joined(&self) -> Result<Vec<Join>> {
        let mut q = self
            .db
            .prepare("SELECT path, host FROM joined ORDER BY position")?;
        q.query_map([], |r| {
            Ok(Join {
                path: r.get(0)?,
                into: r.get(1)?,
            })
        })?
        .collect()
    }

    pub fn set_joined(&mut self, joined: &[Join]) -> Result<()> {
        let tx = self.db.transaction()?;
        tx.execute("DELETE FROM joined", [])?;
        for (i, join) in joined.iter().enumerate() {
            tx.execute(
                "INSERT INTO joined VALUES (?1, ?2, ?3)",
                params![i as i64, join.path, join.into],
            )?;
        }
        tx.commit()
    }

    pub fn save_chat(&self, c: &Record, touched: bool) -> Result<()> {
        self.db
            .prepare_cached("INSERT OR REPLACE INTO chats VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")?
            .execute(params![
                c.key,
                c.title,
                c.title_set,
                c.folder,
                touched,
                c.created_at,
                c.at
            ])?;
        self.save_more(&c.key, &c.more)
    }

    pub fn save_more(&self, key: &str, more: &More) -> Result<()> {
        let data = serde_json::to_string(more).unwrap_or_default();
        self.db
            .prepare_cached("INSERT OR REPLACE INTO more VALUES (?1, ?2)")?
            .execute([key, &data])?;
        Ok(())
    }

    /// Takes a chat out of the open list: into the history if it was touched,
    /// otherwise it leaves no trace.
    pub fn close_chat(&mut self, key: &str, now: i64) -> Result<()> {
        let tx = self.db.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO history
             SELECT key, title, title_set, folder, created_at, ?2 FROM chats
             WHERE key = ?1 AND touched",
            params![key, now],
        )?;
        tx.execute(
            "DELETE FROM commands WHERE chat_key = ?1
             AND EXISTS (SELECT 1 FROM chats WHERE key = ?1 AND NOT touched)",
            [key],
        )?;
        tx.execute(
            "DELETE FROM more WHERE key = ?1 AND NOT EXISTS (SELECT 1 FROM history WHERE key = ?1)",
            [key],
        )?;
        tx.execute("DELETE FROM chats WHERE key = ?1", [key])?;
        tx.commit()
    }

    /// Chats left open by the previous run, in their order. Those that were
    /// never used are forgotten.
    pub fn left_open(&mut self) -> Result<Vec<Record>> {
        let tx = self.db.transaction()?;
        tx.execute("DELETE FROM chats WHERE NOT touched", [])?;
        tx.commit()?;
        let sql = format!("SELECT {COLUMNS} FROM chats c ORDER BY created_at");
        let mut q = self.db.prepare(&sql)?;
        let mut open: Vec<Record> = q.query_map([], record)?.collect::<Result<_>>()?;
        open.sort_by_key(|r| r.more.place);
        Ok(open)
    }

    /// All closed chats, newest first.
    pub fn history(&self) -> Result<Vec<Record>> {
        let sql = format!("SELECT {COLUMNS} FROM history c ORDER BY at DESC, rowid DESC");
        let mut q = self.db.prepare(&sql)?;
        q.query_map([], record)?.collect()
    }

    pub fn history_item(&self, key: &str) -> Result<Option<Record>> {
        let sql = format!("SELECT {COLUMNS} FROM history c WHERE key = ?1");
        self.db.query_row(&sql, [key], record).optional()
    }

    /// For each chat that ran a command containing `text`, the latest such command.
    pub fn commands_with(&self, text: &str) -> Result<HashMap<String, String>> {
        let mut q = self.db.prepare_cached(
            "SELECT chat_key, command, MAX(at) FROM commands
             WHERE instr(lower(command), lower(?1)) GROUP BY chat_key",
        )?;
        q.query_map([text], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect()
    }

    pub fn remove_history(&self, key: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM history WHERE key = ?1", [key])?;
        Ok(())
    }

    pub fn add_command(&self, key: &str, folder: &str, at: i64, command: &str) -> Result<()> {
        self.db
            .prepare_cached("INSERT INTO commands VALUES (?1, ?2, ?3, ?4)")?
            .execute(params![key, folder, at, command])?;
        Ok(())
    }
}

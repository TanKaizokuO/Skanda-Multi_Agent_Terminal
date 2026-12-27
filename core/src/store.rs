//! SQLite: settings, pins, open chats, history and commands. No output is stored.

use rusqlite::{Connection, OptionalExtension, Result, params};
use std::collections::HashMap;
use std::path::Path;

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
}

pub struct Store {
    db: Connection,
}

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pins (position INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS chats (key TEXT PRIMARY KEY, title TEXT NOT NULL, title_set INTEGER NOT NULL,
  folder TEXT NOT NULL, touched INTEGER NOT NULL, created_at INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS history (key TEXT PRIMARY KEY, title TEXT NOT NULL, title_set INTEGER NOT NULL,
  folder TEXT NOT NULL, created_at INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS commands (chat_key TEXT NOT NULL, folder TEXT NOT NULL, at INTEGER NOT NULL,
  command TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS commands_chat ON commands (chat_key);
PRAGMA user_version = 1;
";

const COLUMNS: &str = "key, title, title_set, folder, created_at, at";

fn record(row: &rusqlite::Row) -> Result<Record> {
    Ok(Record {
        key: row.get(0)?,
        title: row.get(1)?,
        title_set: row.get(2)?,
        folder: row.get(3)?,
        created_at: row.get(4)?,
        at: row.get(5)?,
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
        tx.execute("DELETE FROM chats WHERE key = ?1", [key])?;
        tx.commit()
    }

    /// Chats left open by the previous run.
    pub fn close_all(&mut self, now: i64) -> Result<()> {
        let keys: Vec<String> = {
            let mut q = self.db.prepare("SELECT key FROM chats ORDER BY at")?;
            q.query_map([], |r| r.get(0))?.collect::<Result<_>>()?
        };
        keys.iter().try_for_each(|key| self.close_chat(key, now))
    }

    /// All closed chats, newest first.
    pub fn history(&self) -> Result<Vec<Record>> {
        let sql = format!("SELECT {COLUMNS} FROM history ORDER BY at DESC, rowid DESC");
        let mut q = self.db.prepare(&sql)?;
        q.query_map([], record)?.collect()
    }

    pub fn history_item(&self, key: &str) -> Result<Option<Record>> {
        let sql = format!("SELECT {COLUMNS} FROM history WHERE key = ?1");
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

//! SQLite: settings, pins, joined folders, saved entries, open chats, history and commands. No output is stored.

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
    /// It was started as the Orchestrator and may have workers.
    pub orchestrator: bool,
    /// The key of the Orchestrator that started this chat as a worker.
    pub parent: Option<String>,
    /// The account of each agent that was started here, by the agent's command.
    /// Empty is the normal one.
    pub accounts: BTreeMap<String, String>,
    /// Where Claude Code keeps the conversation.
    pub transcript: Option<String>,
    /// It is shown as a talk and not as a terminal.
    pub talk: bool,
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

/// A command or prompt the user has saved under a name: `Quick` of PROTOCOL.md.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Quick {
    pub id: i64,
    pub name: String,
    pub text: String,
    /// The one folder it is for; every folder without one.
    pub folder: Option<String>,
    /// Enter follows it, where that is safe. Otherwise it is only typed.
    pub run: bool,
}

/// An account the user has added. Its id is also the name of its folder.
#[derive(Debug, Clone, PartialEq)]
pub struct Account {
    pub id: String,
    /// The command of the agent it is for.
    pub agent: String,
    pub name: String,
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
CREATE TABLE IF NOT EXISTS quick (id INTEGER PRIMARY KEY AUTOINCREMENT, position INTEGER NOT NULL,
  name TEXT NOT NULL, text TEXT NOT NULL, folder TEXT, run INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS accounts (position INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  agent TEXT NOT NULL, name TEXT NOT NULL);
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

    pub fn quick(&self) -> Result<Vec<Quick>> {
        let mut q = self
            .db
            .prepare("SELECT id, name, text, folder, run FROM quick ORDER BY position, id")?;
        q.query_map([], |r| {
            Ok(Quick {
                id: r.get(0)?,
                name: r.get(1)?,
                text: r.get(2)?,
                folder: r.get(3)?,
                run: r.get(4)?,
            })
        })?
        .collect()
    }

    /// Adds an entry at the end and gives it its id, or changes the one with
    /// the id it has. `false` when there is none with that id.
    pub fn save_quick(&self, entry: &mut Quick) -> Result<bool> {
        let e = &*entry;
        if e.id != 0 {
            let changed = self.db.execute(
                "UPDATE quick SET name = ?2, text = ?3, folder = ?4, run = ?5 WHERE id = ?1",
                params![e.id, e.name, e.text, e.folder, e.run],
            )?;
            return Ok(changed > 0);
        }
        self.db.execute(
            "INSERT INTO quick (position, name, text, folder, run)
             SELECT coalesce(max(position), 0) + 1, ?1, ?2, ?3, ?4 FROM quick",
            params![e.name, e.text, e.folder, e.run],
        )?;
        entry.id = self.db.last_insert_rowid();
        Ok(true)
    }

    pub fn remove_quick(&self, id: i64) -> Result<()> {
        self.db.execute("DELETE FROM quick WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn order_quick(&mut self, ids: &[i64]) -> Result<()> {
        let tx = self.db.transaction()?;
        for (i, id) in ids.iter().enumerate() {
            tx.execute(
                "UPDATE quick SET position = ?2 WHERE id = ?1",
                params![id, i as i64],
            )?;
        }
        tx.commit()
    }

    pub fn accounts(&self) -> Result<Vec<Account>> {
        let mut q = self
            .db
            .prepare_cached("SELECT id, agent, name FROM accounts ORDER BY position")?;
        q.query_map([], |r| {
            Ok(Account {
                id: r.get(0)?,
                agent: r.get(1)?,
                name: r.get(2)?,
            })
        })?
        .collect()
    }

    pub fn add_account(&self, account: &Account) -> Result<()> {
        self.db.execute(
            "INSERT INTO accounts (id, agent, name) VALUES (?1, ?2, ?3)",
            [&account.id, &account.agent, &account.name],
        )?;
        Ok(())
    }

    /// `false` when there is none with that id.
    pub fn rename_account(&self, id: &str, name: &str) -> Result<bool> {
        let changed = self
            .db
            .execute("UPDATE accounts SET name = ?2 WHERE id = ?1", [id, name])?;
        Ok(changed > 0)
    }

    /// New chats get the normal account again if they got this one.
    pub fn remove_account(&mut self, id: &str) -> Result<()> {
        let tx = self.db.transaction()?;
        tx.execute("DELETE FROM accounts WHERE id = ?1", [id])?;
        tx.execute(
            "DELETE FROM settings WHERE name LIKE 'account.%' AND value = ?1",
            [id],
        )?;
        tx.commit()
    }

    /// The account for new chats, once the user has chosen one.
    pub fn account_chosen(&self, agent: &str) -> Result<Option<String>> {
        self.db
            .query_row(
                "SELECT value FROM settings WHERE name = 'account.' || ?1",
                [agent],
                |r| r.get(0),
            )
            .optional()
    }

    pub fn choose_account(&self, agent: &str, id: &str) -> Result<()> {
        self.db.execute(
            "INSERT OR REPLACE INTO settings VALUES ('account.' || ?1, ?2)",
            [agent, id],
        )?;
        Ok(())
    }

    /// Go on with another account after a limit, without a question?
    pub fn accounts_switch(&self) -> Result<bool> {
        let on = self.db.query_row(
            "SELECT value = 'on' FROM settings WHERE name = 'accounts.switch'",
            [],
            |r| r.get(0),
        );
        Ok(on.optional()?.unwrap_or(false))
    }

    pub fn set_accounts_switch(&self, on: bool) -> Result<()> {
        self.db.execute(
            "INSERT OR REPLACE INTO settings VALUES ('accounts.switch', ?1)",
            [if on { "on" } else { "off" }],
        )?;
        Ok(())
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

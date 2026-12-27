//! SQLite storage for settings and saved tabs.

use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::Result;

/// Schema changes, in order. A database is at version N once the first N entries were applied,
/// so new changes are only ever appended.
const MIGRATIONS: &[&str] = &["
    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE tabs (
        id       TEXT PRIMARY KEY,
        position INTEGER NOT NULL,
        title    TEXT NOT NULL,
        path     TEXT,
        active   INTEGER NOT NULL DEFAULT 0
    );
"];

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Save the open tabs on exit and bring them back on the next start.
    pub save_tabs_on_exit: bool,
    /// Convert animated GIFs to video so they can be paused and scrubbed.
    pub gif_to_video: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedTab {
    pub id: String,
    pub title: String,
    pub path: Option<String>,
    #[serde(default)]
    pub active: bool,
}

pub struct Database {
    connection: Mutex<Connection>,
}

impl Database {
    /// Opens the database at `path`, creating the file, its folder and the schema as needed.
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        Self::prepare(Connection::open(path)?)
    }

    /// A database that lives only as long as the process does.
    pub fn in_memory() -> Result<Self> {
        Self::prepare(Connection::open_in_memory()?)
    }

    fn prepare(mut connection: Connection) -> Result<Self> {
        migrate(&mut connection)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    fn connection(&self) -> MutexGuard<'_, Connection> {
        self.connection.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The stored settings. Anything missing or unreadable falls back to its default.
    pub fn settings(&self) -> Result<Settings> {
        let connection = self.connection();
        let mut statement = connection.prepare("SELECT key, value FROM settings")?;
        let rows = statement.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;

        let mut stored = Map::new();
        for row in rows {
            let (key, value) = row?;
            if let Ok(value) = serde_json::from_str(&value) {
                stored.insert(key, value);
            }
        }
        Ok(serde_json::from_value(Value::Object(stored)).unwrap_or_default())
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<()> {
        let Value::Object(fields) = serde_json::to_value(settings).unwrap_or_default() else {
            return Ok(());
        };
        let mut connection = self.connection();
        let transaction = connection.transaction()?;
        for (key, value) in fields {
            transaction.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                params![key, value.to_string()],
            )?;
        }
        transaction.commit()?;
        Ok(())
    }

    /// The saved tabs, in the order they were saved.
    pub fn tabs(&self) -> Result<Vec<SavedTab>> {
        let connection = self.connection();
        let mut statement = connection.prepare("SELECT id, title, path, active FROM tabs ORDER BY position")?;
        let tabs = statement
            .query_map([], |row| {
                Ok(SavedTab {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    path: row.get(2)?,
                    active: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(tabs)
    }

    /// Replaces the saved tabs with `tabs`, all or nothing.
    pub fn replace_tabs(&self, tabs: &[SavedTab]) -> Result<()> {
        let mut connection = self.connection();
        let transaction = connection.transaction()?;
        transaction.execute("DELETE FROM tabs", [])?;
        {
            let mut insert = transaction
                .prepare("INSERT INTO tabs (id, position, title, path, active) VALUES (?1, ?2, ?3, ?4, ?5)")?;
            for (position, tab) in tabs.iter().enumerate() {
                insert.execute(params![tab.id, position as i64, tab.title, tab.path, tab.active])?;
            }
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn clear_tabs(&self) -> Result<()> {
        self.connection().execute("DELETE FROM tabs", [])?;
        Ok(())
    }
}

fn migrate(connection: &mut Connection) -> rusqlite::Result<()> {
    let applied: u32 = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
    for (version, migration) in (1u32..).zip(MIGRATIONS).skip(applied as usize) {
        let transaction = connection.transaction()?;
        transaction.execute_batch(migration)?;
        transaction.pragma_update(None, "user_version", version)?;
        transaction.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(id: &str, path: Option<&str>, active: bool) -> SavedTab {
        SavedTab {
            id: id.into(),
            title: format!("{id}.png"),
            path: path.map(Into::into),
            active,
        }
    }

    #[test]
    fn settings_start_at_their_defaults() {
        let db = Database::in_memory().unwrap();
        assert_eq!(db.settings().unwrap(), Settings::default());
    }

    #[test]
    fn settings_round_trip() {
        let db = Database::in_memory().unwrap();
        let settings = Settings {
            save_tabs_on_exit: true,
            gif_to_video: false,
        };
        db.save_settings(&settings).unwrap();
        assert_eq!(db.settings().unwrap(), settings);

        let changed = Settings {
            save_tabs_on_exit: true,
            gif_to_video: true,
        };
        db.save_settings(&changed).unwrap();
        assert_eq!(db.settings().unwrap(), changed);
    }

    #[test]
    fn unknown_and_broken_settings_are_ignored() {
        let db = Database::in_memory().unwrap();
        db.save_settings(&Settings {
            save_tabs_on_exit: true,
            gif_to_video: true,
        })
        .unwrap();
        db.connection()
            .execute_batch(
                "INSERT INTO settings (key, value) VALUES ('fromTheFuture', '42'), ('garbage', '{not json');
                 UPDATE settings SET value = 'true' WHERE key = 'gifToVideo';",
            )
            .unwrap();

        assert_eq!(
            db.settings().unwrap(),
            Settings {
                save_tabs_on_exit: true,
                gif_to_video: true
            }
        );
    }

    #[test]
    fn a_setting_of_the_wrong_type_resets_to_defaults() {
        let db = Database::in_memory().unwrap();
        db.connection()
            .execute("INSERT INTO settings (key, value) VALUES ('gifToVideo', '\"yes\"')", [])
            .unwrap();
        assert_eq!(db.settings().unwrap(), Settings::default());
    }

    #[test]
    fn tabs_keep_their_order_and_fields() {
        let db = Database::in_memory().unwrap();
        let tabs = vec![
            tab("c", Some("/pics/c.png"), false),
            tab("a", None, true),
            tab("b", Some("/pics/b.png"), false),
        ];
        db.replace_tabs(&tabs).unwrap();
        assert_eq!(db.tabs().unwrap(), tabs);
    }

    #[test]
    fn saving_replaces_the_previous_tabs() {
        let db = Database::in_memory().unwrap();
        db.replace_tabs(&[tab("a", Some("/a.png"), true), tab("b", Some("/b.png"), false)])
            .unwrap();
        db.replace_tabs(&[tab("b", Some("/b.png"), true)]).unwrap();
        assert_eq!(db.tabs().unwrap(), [tab("b", Some("/b.png"), true)]);
    }

    #[test]
    fn a_failed_save_keeps_the_previous_tabs() {
        let db = Database::in_memory().unwrap();
        let saved = vec![tab("a", Some("/a.png"), true)];
        db.replace_tabs(&saved).unwrap();

        let duplicated = [tab("x", None, false), tab("x", None, false)];
        assert!(db.replace_tabs(&duplicated).is_err());
        assert_eq!(db.tabs().unwrap(), saved);
    }

    #[test]
    fn clearing_removes_all_tabs() {
        let db = Database::in_memory().unwrap();
        db.replace_tabs(&[tab("a", Some("/a.png"), true)]).unwrap();
        db.clear_tabs().unwrap();
        assert!(db.tabs().unwrap().is_empty());
    }

    #[test]
    fn data_survives_reopening_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested/folders/silverload.db");
        let settings = Settings {
            save_tabs_on_exit: true,
            gif_to_video: true,
        };
        let tabs = vec![tab("a", Some("/a.png"), true)];

        {
            let db = Database::open(&path).unwrap();
            db.save_settings(&settings).unwrap();
            db.replace_tabs(&tabs).unwrap();
        }

        let db = Database::open(&path).unwrap();
        assert_eq!(db.settings().unwrap(), settings);
        assert_eq!(db.tabs().unwrap(), tabs);
    }

    #[test]
    fn migrations_run_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("silverload.db");
        drop(Database::open(&path).unwrap());

        let db = Database::open(&path).unwrap();
        let version: u32 = db
            .connection()
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version as usize, MIGRATIONS.len());
    }

    #[test]
    fn a_file_that_is_not_a_database_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("silverload.db");
        fs::write(&path, "this is definitely not sqlite").unwrap();
        assert!(Database::open(&path).is_err());
    }
}

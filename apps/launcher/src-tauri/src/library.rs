//! Persisted installed-servers library.
//!
//! A record of what the player has installed/played, so the Library, Downloads,
//! and globe have real entries to render and an installed server can be
//! re-launched from its stored play target. Like `settings.json`, it lives at
//! `<app data>/library.json` under the one hermetic root, so "Remove all data"
//! wipes it with everything else. The Rust side stays dumb (raw JSON in/out);
//! the frontend owns the schema + normalization (see `lib/library.ts`).

use std::fs;
use std::io;
use std::path::PathBuf;

use tauri::Manager;

fn data_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))
}

fn library_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_root(app)?.join("library.json"))
}

/// Read the persisted library as raw JSON (the frontend normalizes), or null if
/// nothing has been installed yet.
#[tauri::command]
pub fn library_read(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let path = library_file(&app)?;
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("parse library: {e}")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(serde_json::Value::Null),
        Err(e) => Err(format!("read library: {e}")),
    }
}

/// Persist the library to `<app data>/library.json`.
#[tauri::command]
pub fn library_write(app: tauri::AppHandle, library: serde_json::Value) -> Result<(), String> {
    let path = library_file(&app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create data dir: {e}"))?;
    }
    let body = serde_json::to_vec_pretty(&library).map_err(|e| format!("encode library: {e}"))?;
    fs::write(&path, body).map_err(|e| format!("write library: {e}"))
}

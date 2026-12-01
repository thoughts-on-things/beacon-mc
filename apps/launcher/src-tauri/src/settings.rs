//! Hermetic app state: settings + data-folder management.
//!
//! Everything the launcher creates lives under one app-data root —
//! `runtimes/` (bundled Java), `instances/<id>/` (client, libraries, assets,
//! natives, mods, and the game's own saves/config), and `settings.json`. Storing
//! settings here (instead of the WebView's localStorage, which WebKit keeps in a
//! separate dir) means deleting this one folder removes everything: clean
//! install, clean uninstall. The one credential that lives elsewhere — the
//! Microsoft refresh token in the OS keychain — is cleared alongside the folder
//! in `remove_all_data`, so the wipe is still hermetic.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use tauri::Manager;

/// The single hermetic root: `<app data>/io.beacon-mc.BeaconLauncher`.
pub(crate) fn data_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))
}

fn settings_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_root(app)?.join("settings.json"))
}

/// Read persisted settings as raw JSON (the frontend normalizes), or null if
/// none have been saved yet.
#[tauri::command]
pub fn settings_read(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let path = settings_file(&app)?;
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("parse settings: {e}")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(serde_json::Value::Null),
        Err(e) => Err(format!("read settings: {e}")),
    }
}

/// Persisted settings for native-side policy checks (e.g. the game-options
/// sync gate). Absent or unreadable reads as `Null` — callers fall back to
/// the same defaults the frontend's normalizer applies.
pub(crate) fn read_settings(app: &tauri::AppHandle) -> serde_json::Value {
    settings_file(app)
        .ok()
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(serde_json::Value::Null)
}

/// Persist settings to `<app data>/settings.json`.
#[tauri::command]
pub fn settings_write(app: tauri::AppHandle, settings: serde_json::Value) -> Result<(), String> {
    let path = settings_file(&app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create data dir: {e}"))?;
    }
    let body = serde_json::to_vec_pretty(&settings).map_err(|e| format!("encode settings: {e}"))?;
    fs::write(&path, body).map_err(|e| format!("write settings: {e}"))
}

/// The absolute data root, for display ("everything lives here").
#[tauri::command]
pub fn data_dir(app: tauri::AppHandle) -> Result<String, String> {
    Ok(data_root(&app)?.to_string_lossy().into_owned())
}

/// Reveal the data root in the OS file manager.
#[tauri::command]
pub fn reveal_data_dir(app: tauri::AppHandle) -> Result<(), String> {
    let dir = data_root(&app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("create data dir: {e}"))?;
    open_in_file_manager(&dir)
}

/// Remove the entire data root — one-click uninstall of everything the launcher
/// downloaded (runtimes, instances, settings) — and forget the signed-in
/// account. The refresh token lives in the OS keychain, outside the data root,
/// so wiping the folder alone would leave the user effectively signed in.
/// Clear the credential FIRST so even a partial folder removal leaves nothing
/// behind.
#[tauri::command]
pub fn remove_all_data(
    app: tauri::AppHandle,
    auth: tauri::State<'_, crate::auth::AuthState>,
) -> Result<(), String> {
    crate::auth::forget(&auth);
    crate::beacon_session::forget_all();
    let dir = data_root(&app)?;
    match fs::remove_dir_all(&dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("remove data: {e}")),
    }
}

/// Open a directory in the platform file manager. Only ever called with an
/// app-controlled path — the fixed data root, or a sanitized instance dir
/// (never raw user input).
pub(crate) fn open_in_file_manager(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "windows")]
    let program = "explorer";
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = "xdg-open";

    std::process::Command::new(program)
        .arg(path)
        .spawn()
        .map_err(|e| format!("open file manager: {e}"))?;
    Ok(())
}

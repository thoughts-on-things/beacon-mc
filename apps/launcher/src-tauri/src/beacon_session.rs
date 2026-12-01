//! Per-beacon launcher session tokens, kept in the OS keychain.
//!
//! Each beacon mints the launcher a first-party Beacon session (a bearer token,
//! after the silent Atlas-brokered identity check — see src/lib/beacon-session.ts
//! and apps/web/src/app/auth/launcher/*). It's a durable credential, the
//! launcher's equivalent of the web session cookie, so it lives in the keychain
//! next to the Microsoft refresh token rather than in the data folder or the
//! webview's persistent reach.
//!
//! All origins share ONE keychain entry holding a `{ origin: token }` JSON map:
//! that keeps each beacon's session isolated while making "remove all data" a
//! single delete (`forget_all`), without the keyring crate having to enumerate
//! accounts.

use std::collections::HashMap;

use keyring::Entry;

// Same service as the Microsoft refresh token (see auth.rs); a distinct account
// holds the session map.
const KEYCHAIN_SERVICE: &str = "io.beacon-mc.BeaconLauncher";
const KEYCHAIN_ACCOUNT: &str = "beacon-sessions";

fn keychain() -> Result<Entry, String> {
    Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT).map_err(|e| format!("keychain unavailable: {e}"))
}

/// Load the origin→token map, or empty when absent / unreadable / malformed.
fn load_map() -> HashMap<String, String> {
    keychain()
        .ok()
        .and_then(|entry| entry.get_password().ok())
        .and_then(|json| serde_json::from_str::<HashMap<String, String>>(&json).ok())
        .unwrap_or_default()
}

fn store_map(map: &HashMap<String, String>) -> Result<(), String> {
    let json = serde_json::to_string(map).map_err(|e| format!("serialize sessions: {e}"))?;
    keychain()?
        .set_password(&json)
        .map_err(|e| format!("store beacon session: {e}"))
}

/// The stored Beacon session token for an origin, or None when this beacon has
/// not been linked yet (the launcher then runs the silent link).
#[tauri::command]
pub fn beacon_session_get(origin: String) -> Option<String> {
    load_map().get(&origin).cloned()
}

/// Store (or replace) the Beacon session token for an origin.
#[tauri::command]
pub fn beacon_session_set(origin: String, token: String) -> Result<(), String> {
    let mut map = load_map();
    map.insert(origin, token);
    store_map(&map)
}

/// Forget the Beacon session token for one origin (re-link after a 401, or a
/// per-beacon sign-out). A missing entry is success.
#[tauri::command]
pub fn beacon_session_clear(origin: String) -> Result<(), String> {
    let mut map = load_map();
    if map.remove(&origin).is_none() {
        return Ok(());
    }
    if map.is_empty() {
        forget_all();
        return Ok(());
    }
    store_map(&map)
}

/// Drop every stored Beacon session. Called by the remove-all-data wipe (the
/// tokens live outside the data root, so a folder delete alone would leave them).
pub(crate) fn forget_all() {
    if let Ok(entry) = keychain() {
        let _ = entry.delete_credential();
    }
}

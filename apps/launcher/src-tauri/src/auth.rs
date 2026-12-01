//! Native Microsoft sign-in (public client, device-code flow) + secure refresh-
//! token storage.
//!
//! The launcher is a PUBLIC OAuth client: it holds NO client secret, and the
//! BEACON never sees Microsoft/Xbox/Minecraft tokens — only an Atlas-signed
//! identity assertion. The frontend gets a short-lived Microsoft *access* token,
//! which it (a) trades for a Minecraft session via the shared @beacon/shared
//! exchange — the access token has to reach the webview anyway, it becomes the
//! game's `--accessToken` — and (b) presents to ATLAS, the broker that owns
//! Minecraft verification, when linking a Beacon session (see beacon_session.rs
//! and src/lib/beacon-session.ts). The long-lived refresh token is the one
//! credential worth protecting: it lives ONLY in the OS keychain and never
//! crosses into the webview.
//!
//! Tokens are never logged and never `Debug`-printed: the response structs hold
//! `access_token`/`refresh_token` but deliberately do NOT derive `Debug`, so a
//! stray `{:?}` can't leak them.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::instance::http_client;

// Personal Microsoft accounts (`consumers`) own Minecraft Java; that's the
// tenant the broker uses too.
const DEVICECODE_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode";
const TOKEN_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const DEVICE_CODE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";

/// Keychain coordinates for the one stored secret (the refresh token).
const KEYCHAIN_SERVICE: &str = "io.beacon-mc.BeaconLauncher";
const KEYCHAIN_ACCOUNT: &str = "microsoft-refresh-token";

/// The in-flight device authorization. The `device_code` is a bearer-grade
/// secret used to poll for the token, so it stays in Rust state and is never
/// returned to the webview. Deliberately not `Debug`.
struct PendingDeviceAuth {
    device_code: String,
}

/// Holds the in-flight device authorization between `auth_device_start` and the
/// `auth_device_poll` loop. Managed by Tauri.
#[derive(Default)]
pub struct AuthState {
    pending: Mutex<Option<PendingDeviceAuth>>,
}

/* ── Microsoft OAuth response shapes (grounded in the device-code docs) ─── */

#[derive(Deserialize)]
struct DeviceCodeResponse {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    interval: u64,
    #[serde(default)]
    message: Option<String>,
}

/// One token response — success OR a polling error — parsed from the same body.
/// No `Debug`: it carries the tokens.
#[derive(Deserialize)]
struct TokenResponse {
    #[serde(default)]
    access_token: Option<String>,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

/// OAuth error envelope for non-token failures (device-code request). Safe to
/// surface: it carries no secret, and `error`/`error_description` are exactly
/// the actionable hint when an Azure app isn't set up for public/device flows.
#[derive(Deserialize)]
struct OAuthError {
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    error_description: Option<String>,
}

/* ── Frontend-facing DTOs ─────────────────────────────────────────────── */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCodeStart {
    /// The short code the user types at the verification page.
    user_code: String,
    /// Where the user enters the code (e.g. https://microsoft.com/devicelogin).
    verification_uri: String,
    /// Seconds until the device/user codes expire (typically 900).
    expires_in: u64,
    /// Minimum seconds between polls (the JS loop honors this + `slow_down`).
    interval: u64,
    /// Human-readable instructions from Microsoft.
    message: Option<String>,
}

/// The outcome of one poll. `status` drives the sign-in UI's loop.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PollResult {
    /// "complete" | "pending" | "slow_down" | "expired" | "declined" | "error".
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

impl PollResult {
    fn of(status: &str) -> Self {
        PollResult {
            status: status.to_string(),
            message: None,
        }
    }
    fn error(message: impl Into<String>) -> Self {
        PollResult {
            status: "error".to_string(),
            message: Some(message.into()),
        }
    }
}

/* ── Pure poll-state mapping (unit-tested) ────────────────────────────── */

/// Map a token response to a poll status. A present `access_token` means the
/// user finished; otherwise the OAuth `error` says where we are in the flow.
fn classify_poll(body: &TokenResponse) -> PollResult {
    if body.access_token.is_some() {
        return PollResult::of("complete");
    }
    match body.error.as_deref() {
        Some("authorization_pending") => PollResult::of("pending"),
        // RFC 8628: the client polled too fast — back off. (Not in Microsoft's
        // documented table, but Azure returns it; honor it.)
        Some("slow_down") => PollResult::of("slow_down"),
        Some("expired_token") => PollResult::of("expired"),
        Some("authorization_declined") => PollResult::of("declined"),
        Some(other) => PollResult::error(other.to_string()),
        None => PollResult::error("unexpected token response"),
    }
}

/* ── Keychain (the refresh token's only home) ─────────────────────────── */

fn keychain() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
        .map_err(|e| format!("keychain unavailable: {e}"))
}

fn store_refresh_token(token: &str) -> Result<(), String> {
    keychain()?
        .set_password(token)
        .map_err(|e| format!("store refresh token: {e}"))
}

/// Read the stored refresh token, or `None` when there isn't one / the keychain
/// is unreachable. Degrades to "not signed in" rather than failing: an ad-hoc-
/// signed dev rebuild changes the app's keychain ACL, which surfaces as a
/// missing/locked entry — the user just signs in again, never a crash.
fn load_refresh_token() -> Option<String> {
    keychain().ok().and_then(|entry| entry.get_password().ok())
}

fn clear_refresh_token() {
    if let Ok(entry) = keychain() {
        let _ = entry.delete_credential();
    }
}

/* ── Commands ─────────────────────────────────────────────────────────── */

/// Begin device-code sign-in: request a user code + verification URL and stash
/// the device code for polling. `scope` should include `offline_access` so the
/// token response carries a refresh token.
#[tauri::command]
pub async fn auth_device_start(
    state: tauri::State<'_, AuthState>,
    client_id: String,
    scope: String,
) -> Result<DeviceCodeStart, String> {
    let res = http_client()
        .post(DEVICECODE_URL)
        .form(&[("client_id", client_id.as_str()), ("scope", scope.as_str())])
        .send()
        .await
        .map_err(|e| format!("request device code: {e}"))?;

    let status = res.status();
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("read device code response: {e}"))?;
    if !status.is_success() {
        return Err(format!(
            "Microsoft device-code request failed ({status}){}",
            oauth_error_detail(&bytes)
        ));
    }
    let body: DeviceCodeResponse =
        serde_json::from_slice(&bytes).map_err(|e| format!("parse device code: {e}"))?;

    *state
        .pending
        .lock()
        .map_err(|_| "auth state poisoned".to_string())? = Some(PendingDeviceAuth {
        device_code: body.device_code,
    });

    Ok(DeviceCodeStart {
        user_code: body.user_code,
        verification_uri: body.verification_uri,
        expires_in: body.expires_in,
        interval: body.interval,
        message: body.message,
    })
}

/// Poll once for the token. On "complete" the refresh token is stored in the
/// keychain and the pending state is cleared; "expired"/"declined" also clear
/// it. The JS loop drives the interval and stops on a terminal status.
#[tauri::command]
pub async fn auth_device_poll(
    state: tauri::State<'_, AuthState>,
    client_id: String,
) -> Result<PollResult, String> {
    let device_code = {
        let guard = state
            .pending
            .lock()
            .map_err(|_| "auth state poisoned".to_string())?;
        match guard.as_ref() {
            Some(p) => p.device_code.clone(),
            None => return Ok(PollResult::error("no sign-in in progress")),
        }
    };

    let res = http_client()
        .post(TOKEN_URL)
        .form(&[
            ("grant_type", DEVICE_CODE_GRANT),
            ("client_id", client_id.as_str()),
            ("device_code", device_code.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("poll token: {e}"))?;
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("read token response: {e}"))?;
    let body: TokenResponse =
        serde_json::from_slice(&bytes).map_err(|e| format!("parse token response: {e}"))?;

    let result = classify_poll(&body);
    match result.status.as_str() {
        "complete" => {
            let Some(refresh) = body.refresh_token.as_deref() else {
                return Ok(PollResult::error(
                    "Microsoft returned no refresh token — is offline_access in the scope?",
                ));
            };
            store_refresh_token(refresh)?;
            clear_pending(&state);
        }
        "expired" | "declined" => clear_pending(&state),
        _ => {}
    }
    Ok(result)
}

/// Silently acquire a fresh Microsoft access token from the stored refresh
/// token. Returns `None` when there's no stored token or it was revoked/expired
/// (the caller routes back to sign-in). The refresh token never leaves Rust; a
/// rotated one is written straight back to the keychain.
#[tauri::command]
pub async fn auth_acquire_access_token(
    client_id: String,
    scope: String,
) -> Result<Option<String>, String> {
    let Some(refresh) = load_refresh_token() else {
        return Ok(None);
    };

    let res = http_client()
        .post(TOKEN_URL)
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", client_id.as_str()),
            ("refresh_token", refresh.as_str()),
            ("scope", scope.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("refresh token: {e}"))?;
    let status = res.status();
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("read refresh response: {e}"))?;
    let body: TokenResponse =
        serde_json::from_slice(&bytes).map_err(|e| format!("parse refresh response: {e}"))?;

    if let Some(access) = body.access_token {
        if let Some(new_refresh) = body.refresh_token.as_deref() {
            // Best-effort rotation; a failed write just means the next launch
            // refreshes from the previous token (Microsoft keeps it valid).
            let _ = store_refresh_token(new_refresh);
        }
        return Ok(Some(access));
    }
    if body.error.as_deref() == Some("invalid_grant") {
        // The stored token is dead — drop it so the UI shows sign-in instead of
        // retrying a token that will never work.
        clear_refresh_token();
        return Ok(None);
    }
    Err(format!("token refresh failed ({status})"))
}

/// Whether a refresh token is stored (the boot-time signed-in gate).
#[tauri::command]
pub fn auth_has_token() -> bool {
    load_refresh_token().is_some()
}

/// Forget the stored refresh token and any in-flight sign-in. Shared by the
/// `auth_sign_out` command and the remove-all-data wipe: the refresh token is
/// data too, and it lives in the OS keychain, OUTSIDE the data root, so a folder
/// wipe alone would leave the user effectively signed in.
pub(crate) fn forget(state: &tauri::State<'_, AuthState>) {
    clear_refresh_token();
    clear_pending(state);
}

/// Forget the stored refresh token and any in-flight sign-in.
#[tauri::command]
pub fn auth_sign_out(state: tauri::State<'_, AuthState>) -> Result<(), String> {
    forget(&state);
    Ok(())
}

/// Open an external URL (the device-code verification page, the Atlas legal
/// pages) in the user's browser. https anywhere, or http to loopback only (the
/// dev Atlas at http://localhost:3100); anything else — file://, an arbitrary
/// http host, an odd scheme — is refused, so it can't be coerced.
#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    // Match on the parsed HOST, not a string prefix: `starts_with("http://localhost")`
    // would admit `http://localhost.evil.com` and `http://localhost@evil.com` (whose
    // real host is `evil.com`). https is allowed anywhere; http only to loopback.
    let parsed = reqwest::Url::parse(&url).map_err(|_| "invalid url".to_string())?;
    let allowed = match parsed.scheme() {
        "https" => true,
        "http" => matches!(parsed.host_str(), Some("localhost") | Some("127.0.0.1")),
        _ => false,
    };
    if !allowed {
        return Err("refusing to open a non-https, non-loopback url".into());
    }
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "windows")]
    let program = "explorer";
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = "xdg-open";

    std::process::Command::new(program)
        .arg(&url)
        .spawn()
        .map_err(|e| format!("open url: {e}"))?;
    Ok(())
}

fn clear_pending(state: &tauri::State<'_, AuthState>) {
    if let Ok(mut guard) = state.pending.lock() {
        *guard = None;
    }
}

/// Extract the OAuth `error` / `error_description` from a failed request body
/// for a human-readable hint. Only called on non-token failures, so no secret.
fn oauth_error_detail(bytes: &[u8]) -> String {
    let Ok(err) = serde_json::from_slice::<OAuthError>(bytes) else {
        return String::new();
    };
    match (err.error, err.error_description) {
        (Some(code), Some(desc)) => {
            format!(" — {code}: {}", desc.chars().take(280).collect::<String>())
        }
        (Some(code), None) => format!(" — {code}"),
        _ => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_token(json: &str) -> TokenResponse {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn classify_complete_when_access_token_present() {
        let body = parse_token(r#"{"access_token":"eyJ...","refresh_token":"rt"}"#);
        assert_eq!(classify_poll(&body).status, "complete");
    }

    #[test]
    fn classify_maps_each_polling_error() {
        assert_eq!(
            classify_poll(&parse_token(r#"{"error":"authorization_pending"}"#)).status,
            "pending"
        );
        assert_eq!(
            classify_poll(&parse_token(r#"{"error":"slow_down"}"#)).status,
            "slow_down"
        );
        assert_eq!(
            classify_poll(&parse_token(r#"{"error":"expired_token"}"#)).status,
            "expired"
        );
        assert_eq!(
            classify_poll(&parse_token(r#"{"error":"authorization_declined"}"#)).status,
            "declined"
        );
    }

    #[test]
    fn classify_unknown_error_is_error_with_message() {
        let result = classify_poll(&parse_token(r#"{"error":"bad_verification_code"}"#));
        assert_eq!(result.status, "error");
        assert_eq!(result.message.as_deref(), Some("bad_verification_code"));
    }

    #[test]
    fn parses_device_code_response_shape() {
        let json = r#"{
            "device_code":"GMMhmHCXhWEzkobqIHGG...",
            "user_code":"A1B2C3D4",
            "verification_uri":"https://microsoft.com/devicelogin",
            "expires_in":900,
            "interval":5,
            "message":"To sign in, use a web browser..."
        }"#;
        let body: DeviceCodeResponse = serde_json::from_str(json).unwrap();
        assert_eq!(body.user_code, "A1B2C3D4");
        assert_eq!(body.verification_uri, "https://microsoft.com/devicelogin");
        assert_eq!(body.interval, 5);
        assert_eq!(body.expires_in, 900);
    }

    #[test]
    fn oauth_error_detail_surfaces_the_actionable_hint() {
        let body = br#"{"error":"invalid_client","error_description":"AADSTS7000218: enable 'Allow public client flows'."}"#;
        let detail = oauth_error_detail(body);
        assert!(detail.contains("invalid_client"));
        assert!(detail.contains("public client flows"));
    }

    #[test]
    fn oauth_error_detail_empty_for_non_json() {
        assert_eq!(oauth_error_detail(b"<html>nope</html>"), "");
    }
}

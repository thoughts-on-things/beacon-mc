//! Native `FileStore` port for `@beacon/launch`.
//!
//! One install lives under `<app data>/instances/<loadout id>`. The frontend
//! never passes a filesystem root — it passes a loadout id, and the root is
//! derived here, so a malicious manifest path can't escape the instance dir
//! (`safe_join` rejects traversal). `instance_fetch` is the materialize step:
//! download → sha1-verify (in memory, so nothing partial is written on a
//! mismatch) → place, extracting a `natives` jar into the natives dir. Keeping
//! the bytes in Rust is what lets an install of thousands of asset objects skip
//! the IPC round-trip.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use tauri::Manager;

/// One shared client so the asset phase reuses pooled keep-alive connections
/// instead of a TLS handshake per file (thousands, on a fresh install). Shared
/// with the Java provider's Adoptium download.
///
/// No overall request timeout (a JRE is ~50 MB on a slow link), but a connect
/// timeout plus a per-read stall timeout, so a dead connection fails the step
/// instead of hanging the progress UI forever.
pub(crate) fn http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        // reqwest is built with `rustls-no-provider` and panics without a
        // process-wide provider; Err just means one is already installed.
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder()
            .tls_backend_rustls()
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(Duration::from_secs(60))
            .build()
            .expect("build http client")
    })
}

/// An on-disk file, for the planner's diff. Path is instance-relative with
/// forward slashes; no hash (a finished download was verified on write, so the
/// planner matches by size — see `planInstance`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFileDto {
    path: String,
    size_bytes: u64,
}

/// A resolved artifact to materialize. Mirrors the engine's `ResolvedArtifact`;
/// only the fields the store needs are read (extra fields are ignored).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactDto {
    kind: String,
    path: String,
    url: String,
    #[serde(default)]
    sha1: Option<String>,
}

/// The directory under the data root holding every per-loadout instance.
/// Shared with `game_options`, which scans each instance's `options.txt`.
pub(crate) const INSTANCES_DIR: &str = "instances";

/// Resolve the per-loadout root path WITHOUT creating it (the sanitized id can't
/// escape `instances/`). Used by delete/reveal, which must not re-create the dir.
fn instance_path(app: &tauri::AppHandle, loadout_id: &str) -> Result<PathBuf, String> {
    let id = sanitize_id(loadout_id)?;
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?;
    Ok(base.join(INSTANCES_DIR).join(id))
}

/// Per-loadout root under the app data dir, created if missing.
pub(crate) fn instance_root(app: &tauri::AppHandle, loadout_id: &str) -> Result<PathBuf, String> {
    let root = instance_path(app, loadout_id)?;
    fs::create_dir_all(&root).map_err(|e| format!("create {}: {e}", root.display()))?;
    Ok(root)
}

/// A loadout id is an opaque token; allow only filename-safe characters so it
/// can name a directory and can't be `..` or an absolute path.
fn sanitize_id(id: &str) -> Result<&str, String> {
    let ok = !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        && id != "."
        && id != "..";
    if ok {
        Ok(id)
    } else {
        Err(format!("invalid loadout id: {id:?}"))
    }
}

/// Resolve an instance-relative path under `root`, rejecting anything that would
/// escape it (absolute, `..`, empty, or a Windows prefix/root component).
pub(crate) fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    if rel.is_empty() {
        return Err("empty path".into());
    }
    let rel_path = Path::new(rel);
    let mut out = root.to_path_buf();
    for component in rel_path.components() {
        match component {
            Component::Normal(part) => out.push(part),
            // Anything else (RootDir, ParentDir, Prefix, CurDir) is a traversal.
            _ => return Err(format!("unsafe path: {rel}")),
        }
    }
    Ok(out)
}

/// Recursively list files under `dir`, pushing instance-relative entries.
fn walk(dir: &Path, root: &Path, out: &mut Vec<LocalFileDto>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let meta = entry.metadata()?;
        if meta.is_dir() {
            walk(&path, root, out)?;
        } else if meta.is_file() {
            if let Ok(rel) = path.strip_prefix(root) {
                out.push(LocalFileDto {
                    path: rel_to_unix(rel),
                    size_bytes: meta.len(),
                });
            }
        }
    }
    Ok(())
}

/// Instance paths are always forward-slashed, regardless of host OS.
fn rel_to_unix(rel: &Path) -> String {
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Extract a natives jar's contents into the natives dir (skipping `META-INF`).
/// `enclosed_name` drops any entry that would escape via `..` (zip-slip).
fn extract_natives(jar: &Path, natives_dir: &Path) -> Result<(), String> {
    let file = fs::File::open(jar).map_err(|e| format!("open {}: {e}", jar.display()))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("read jar: {e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| format!("jar entry: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(name) = entry.enclosed_name() else {
            continue;
        };
        if name.starts_with("META-INF") {
            continue;
        }
        let out = natives_dir.join(&name);
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
        }
        let mut sink =
            fs::File::create(&out).map_err(|e| format!("write {}: {e}", out.display()))?;
        io::copy(&mut entry, &mut sink).map_err(|e| format!("extract {}: {e}", out.display()))?;
    }
    Ok(())
}

/* ── Commands ────────────────────────────────────────────────────────── */

/// Absolute instance directory (the engine's `FileStore.instanceDir`).
#[tauri::command]
pub fn instance_dir(app: tauri::AppHandle, loadout_id: String) -> Result<String, String> {
    let root = instance_root(&app, &loadout_id)?;
    Ok(root.to_string_lossy().into_owned())
}

/// Files already on disk (`FileStore.list`).
#[tauri::command]
pub fn instance_list(
    app: tauri::AppHandle,
    loadout_id: String,
) -> Result<Vec<LocalFileDto>, String> {
    let root = instance_root(&app, &loadout_id)?;
    let mut out = Vec::new();
    if root.exists() {
        walk(&root, &root, &mut out).map_err(|e| format!("list instance: {e}"))?;
    }
    Ok(out)
}

/// Download, verify, and place one artifact (`FileStore.fetch`).
#[tauri::command]
pub async fn instance_fetch(
    app: tauri::AppHandle,
    loadout_id: String,
    artifact: ArtifactDto,
) -> Result<(), String> {
    // Provenance is already vetted upstream (mods pass the host allowlist;
    // vanilla/loader urls come from Mojang/Fabric meta). Requiring https here is
    // the transport floor — no plaintext fetch, no file://.
    if !artifact.url.starts_with("https://") {
        return Err(format!("refusing non-https download: {}", artifact.url));
    }

    let root = instance_root(&app, &loadout_id)?;
    let dest = safe_join(&root, &artifact.path)?;

    let response = http_client()
        .get(&artifact.url)
        .send()
        .await
        .map_err(|e| format!("download {}: {e}", artifact.url))?;
    if !response.status().is_success() {
        return Err(format!(
            "download {} -> {}",
            artifact.url,
            response.status()
        ));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("read {}: {e}", artifact.url))?;

    // Verify before writing, so a mismatch never leaves a corrupt file behind.
    if let Some(expected) = &artifact.sha1 {
        let got = hex::encode(Sha1::digest(&bytes));
        if !got.eq_ignore_ascii_case(expected) {
            return Err(format!("sha1 mismatch for {}", artifact.path));
        }
    }

    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    fs::write(&dest, &bytes).map_err(|e| format!("write {}: {e}", dest.display()))?;

    if artifact.kind == "natives" {
        extract_natives(&dest, &root.join("natives"))?;
    }
    Ok(())
}

/// Remove one instance-relative file (`FileStore.remove`); a missing file is fine.
#[tauri::command]
pub fn instance_remove(
    app: tauri::AppHandle,
    loadout_id: String,
    path: String,
) -> Result<(), String> {
    let root = instance_root(&app, &loadout_id)?;
    let target = safe_join(&root, &path)?;
    match fs::remove_file(&target) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("remove {}: {e}", target.display())),
    }
}

/// Delete an entire instance — the per-server uninstall. This removes not just
/// the re-downloadable client/mods/libraries/assets but the game's own saves,
/// options, screenshots, and logs for this server, which live under the same
/// dir (the spawn sets `--gameDir` here). That's the hermetic design: one
/// server is one folder. A missing dir is fine (already gone).
#[tauri::command]
pub fn instance_delete(app: tauri::AppHandle, loadout_id: String) -> Result<(), String> {
    let root = instance_path(&app, &loadout_id)?;
    // Keep the player's freshest game options through the uninstall (the
    // shared-options mirror; see game_options.rs). Best-effort: a capture
    // failure must not block the delete.
    if let Ok(data_root) = crate::settings::data_root(&app) {
        let _ = crate::game_options::capture_instance(&data_root, &root);
    }
    match fs::remove_dir_all(&root) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("remove instance {}: {e}", root.display())),
    }
}

/// Clear an instance's re-downloadable loadout files (client, mods, libraries,
/// assets, natives, loader profiles), forcing a fresh download on the next
/// launch — a "reinstall / repair" that fixes a corrupt or stale install without
/// losing the game's own data. The player's saves, options, screenshots, config,
/// and resource/shader packs live under the same instance dir and are KEPT: only
/// the fixed allowlist of engine-managed dirs + `client.jar` is removed. A
/// missing entry (or whole instance) is fine.
#[tauri::command]
pub fn instance_clear_cache(app: tauri::AppHandle, loadout_id: String) -> Result<(), String> {
    let root = instance_path(&app, &loadout_id)?;
    if !root.exists() {
        return Ok(());
    }
    clear_redownloadable(&root)
}

/// ONLY engine-managed, re-downloadable dirs — never saves/config/packs. Split
/// out so it's unit-testable without an `AppHandle`.
const REDOWNLOADABLE: &[&str] = &[
    "mods",
    "libraries",
    "assets",
    "natives",
    "versions",
    "installers",
];

fn clear_redownloadable(root: &Path) -> Result<(), String> {
    for dir in REDOWNLOADABLE {
        let target = root.join(dir);
        match fs::remove_dir_all(&target) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("clear {}: {e}", target.display())),
        }
    }
    let client = root.join("client.jar");
    match fs::remove_file(&client) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("clear client.jar: {e}")),
    }
    Ok(())
}

/// Reveal one server's instance folder in the OS file manager. The path is
/// derived from the sanitized loadout id (never arbitrary input); created if
/// missing so the open never fails on a not-yet-installed server.
#[tauri::command]
pub fn reveal_instance_dir(app: tauri::AppHandle, loadout_id: String) -> Result<(), String> {
    let dir = instance_path(&app, &loadout_id)?;
    fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    crate::settings::open_in_file_manager(&dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_client_installs_its_own_crypto_provider() {
        // reqwest's `rustls-no-provider` panics on build if no process-wide
        // provider exists; nothing else in this test binary installs one.
        let _ = http_client();
        assert!(rustls::crypto::CryptoProvider::get_default().is_some());
    }

    #[test]
    fn safe_join_allows_nested_relative_paths() {
        let root = Path::new("/instances/lo");
        let joined = safe_join(root, "libraries/org/x/x.jar").unwrap();
        assert_eq!(joined, Path::new("/instances/lo/libraries/org/x/x.jar"));
    }

    #[test]
    fn safe_join_rejects_traversal_and_absolute() {
        let root = Path::new("/instances/lo");
        assert!(safe_join(root, "../escape").is_err());
        assert!(safe_join(root, "mods/../../escape").is_err());
        assert!(safe_join(root, "/etc/passwd").is_err());
        assert!(safe_join(root, "").is_err());
    }

    #[test]
    fn sanitize_id_guards_path_segments() {
        assert!(sanitize_id("lo_Forge-1.21.4").is_ok());
        assert!(sanitize_id("..").is_err());
        assert!(sanitize_id("a/b").is_err());
        assert!(sanitize_id("").is_err());
    }

    #[test]
    fn clear_redownloadable_removes_engine_dirs_keeps_player_data() {
        let base = std::env::temp_dir().join(format!("beacon-clear-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        // Engine-managed, re-downloadable (must be cleared).
        fs::create_dir_all(base.join("mods")).unwrap();
        fs::write(base.join("mods/sodium.jar"), b"x").unwrap();
        fs::create_dir_all(base.join("libraries/org")).unwrap();
        fs::write(base.join("libraries/org/a.jar"), b"x").unwrap();
        fs::write(base.join("client.jar"), b"x").unwrap();
        // The player's own data (must be kept).
        fs::create_dir_all(base.join("saves/world")).unwrap();
        fs::write(base.join("saves/world/level.dat"), b"x").unwrap();
        fs::write(base.join("options.txt"), b"x").unwrap();

        clear_redownloadable(&base).unwrap();

        assert!(!base.join("mods").exists());
        assert!(!base.join("libraries").exists());
        assert!(!base.join("client.jar").exists());
        assert!(base.join("saves/world/level.dat").exists());
        assert!(base.join("options.txt").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn sha1_digest_matches_known_value() {
        // The exact primitive instance_fetch verifies a download against.
        // sha1("abc") = a9993e364706816aba3e25717850c26c9cd0d89d
        assert_eq!(
            hex::encode(Sha1::digest(b"abc")),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
    }
}

//! Shared Minecraft options across instances.
//!
//! Each instance is hermetic (`--gameDir` is the instance root), so the game
//! writes `options.txt` — video, audio, controls, language — per instance,
//! and a player's settings would reset on every new server. This module makes
//! those options follow the player without an exit hook: right before a
//! launch, the newest `options.txt` anywhere (any instance, or the mirror
//! below) wins and is copied into the instance about to boot. Whichever file
//! the game wrote last is by definition the player's latest settings, so the
//! scheme stays correct even when the launcher quits while the game runs.
//! (Two games running at once is the one case newest-wins can't arbitrate:
//! the session that saves last wins, like any last-writer scheme.)
//!
//! The mtime is that "when did the game write this" signal, so every copy
//! here preserves the source's mtime — a copy must never claim freshness the
//! game didn't give it (a mirror of January's options stamped "today" would
//! beat a file the game wrote yesterday). It also makes a relaunch with
//! nothing changed copy nothing.
//!
//! `game-options.txt` at the data root mirrors the newest copy so deleting
//! the last-played instance doesn't take the player's settings with it.
//!
//! Scope is deliberately just `options.txt`: per-instance state that should
//! NOT travel (worlds, server list, mod configs, resource pack files) stays
//! put. The "Minecraft options: Shared/Per server" setting is enforced here
//! in the command, next to the mechanism, so every launch entry point goes
//! through the same gate.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// The game's own settings file, at the root of a `--gameDir`.
const OPTIONS_FILE: &str = "options.txt";
/// The data-root mirror of the newest options (survives instance deletes).
const MIRROR_FILE: &str = "game-options.txt";

/// The file's mtime, or None when it doesn't exist (or isn't a file).
fn modified(path: &Path) -> Option<SystemTime> {
    fs::metadata(path)
        .ok()
        .filter(|meta| meta.is_file())
        .and_then(|meta| meta.modified().ok())
}

/// Every place an options file can live under one data root: the mirror plus
/// each instance's own copy.
fn candidates(data_root: &Path) -> Vec<PathBuf> {
    let mut out = vec![data_root.join(MIRROR_FILE)];
    if let Ok(entries) = fs::read_dir(data_root.join(crate::instance::INSTANCES_DIR)) {
        for entry in entries.flatten() {
            out.push(entry.path().join(OPTIONS_FILE));
        }
    }
    out
}

/// The newest existing options file among the candidates.
fn newest(data_root: &Path) -> Option<PathBuf> {
    candidates(data_root)
        .into_iter()
        .filter_map(|path| modified(&path).map(|time| (path, time)))
        .max_by_key(|(_, time)| *time)
        .map(|(path, _)| path)
}

/// Copy `src` over `dest`, preserving the source's mtime (the module
/// invariant above). A missing `src`, the same-file case, and a `dest` that
/// already carries the same-or-newer stamp are all no-ops — the last makes
/// the steady-state relaunch copy nothing.
fn copy_options(src: &Path, dest: &Path) -> Result<(), String> {
    if src == dest {
        return Ok(());
    }
    let Some(src_time) = modified(src) else {
        return Ok(());
    };
    if modified(dest).is_some_and(|dest_time| dest_time >= src_time) {
        return Ok(());
    }
    fs::copy(src, dest)
        .map_err(|e| format!("copy {} -> {}: {e}", src.display(), dest.display()))?;
    // Best-effort: on a filesystem that can't set mtimes the copy merely
    // reads as freshly written.
    let _ = fs::File::options()
        .write(true)
        .open(dest)
        .and_then(|file| file.set_modified(src_time));
    Ok(())
}

/// The pre-launch sync: the newest options anywhere are copied into the
/// instance about to boot and into the mirror. No options anywhere is fine —
/// the game will write its defaults on first run.
pub(crate) fn sync_into_instance(data_root: &Path, instance_dir: &Path) -> Result<(), String> {
    let Some(source) = newest(data_root) else {
        return Ok(());
    };
    copy_options(&source, &instance_dir.join(OPTIONS_FILE))?;
    copy_options(&source, &data_root.join(MIRROR_FILE))
}

/// Capture an instance's options into the mirror — called before
/// `instance_delete`, so uninstalling a server doesn't discard settings the
/// player only ever saved there. `copy_options`' freshness guard makes this
/// a no-op when the mirror is already as new.
pub(crate) fn capture_instance(data_root: &Path, instance_dir: &Path) -> Result<(), String> {
    copy_options(
        &instance_dir.join(OPTIONS_FILE),
        &data_root.join(MIRROR_FILE),
    )
}

/* ── Command ─────────────────────────────────────────────────────────── */

/// Run the pre-launch options sync for one instance. The frontend invokes
/// this right before `runLaunch`; the persisted "Per server" opt-out is
/// honored here, next to the mechanism.
#[tauri::command]
pub fn game_options_sync(app: tauri::AppHandle, loadout_id: String) -> Result<(), String> {
    let enabled = crate::settings::read_settings(&app)
        .get("syncGameOptions")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true);
    if !enabled {
        return Ok(());
    }
    let data_root = crate::settings::data_root(&app)?;
    let instance_dir = crate::instance::instance_root(&app, &loadout_id)?;
    sync_into_instance(&data_root, &instance_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// A fresh fake data root under the OS temp dir, with an `instances/` dir.
    fn temp_root(name: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("beacon-game-options-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("instances")).unwrap();
        root
    }

    /// Write an options file with an explicit age, so "newest" is deterministic
    /// regardless of filesystem mtime granularity.
    fn write_options(path: &Path, body: &str, age_secs: u64) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
        let mtime = SystemTime::now() - Duration::from_secs(age_secs);
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(mtime)
            .unwrap();
    }

    fn read(path: &Path) -> String {
        fs::read_to_string(path).unwrap()
    }

    #[test]
    fn sync_copies_the_newest_instance_options_in_and_mirrors_them() {
        let root = temp_root("newest-wins");
        let old = root.join("instances/old");
        let fresh = root.join("instances/fresh");
        let target = root.join("instances/target");
        fs::create_dir_all(&target).unwrap();
        write_options(&old.join(OPTIONS_FILE), "renderDistance:8", 600);
        write_options(&fresh.join(OPTIONS_FILE), "renderDistance:16", 60);

        sync_into_instance(&root, &target).unwrap();

        assert_eq!(read(&target.join(OPTIONS_FILE)), "renderDistance:16");
        assert_eq!(read(&root.join(MIRROR_FILE)), "renderDistance:16");
        // The older instance is left alone — only the booting one is seeded.
        assert_eq!(read(&old.join(OPTIONS_FILE)), "renderDistance:8");
    }

    #[test]
    fn sync_with_no_options_anywhere_is_a_no_op() {
        let root = temp_root("empty");
        let target = root.join("instances/target");
        fs::create_dir_all(&target).unwrap();

        sync_into_instance(&root, &target).unwrap();

        assert!(!target.join(OPTIONS_FILE).exists());
        assert!(!root.join(MIRROR_FILE).exists());
    }

    #[test]
    fn sync_prefers_the_mirror_after_the_source_instance_is_gone() {
        let root = temp_root("mirror-wins");
        let target = root.join("instances/target");
        fs::create_dir_all(&target).unwrap();
        write_options(&target.join(OPTIONS_FILE), "stale", 600);
        write_options(&root.join(MIRROR_FILE), "kept-from-deleted", 60);

        sync_into_instance(&root, &target).unwrap();

        assert_eq!(read(&target.join(OPTIONS_FILE)), "kept-from-deleted");
    }

    #[test]
    fn sync_keeps_the_booting_instances_own_options_when_newest() {
        let root = temp_root("self-newest");
        let target = root.join("instances/target");
        write_options(&target.join(OPTIONS_FILE), "mine", 60);
        write_options(
            &root.join("instances/other").join(OPTIONS_FILE),
            "theirs",
            600,
        );

        sync_into_instance(&root, &target).unwrap();

        assert_eq!(read(&target.join(OPTIONS_FILE)), "mine");
        assert_eq!(read(&root.join(MIRROR_FILE)), "mine");
    }

    #[test]
    fn capture_updates_the_mirror_only_when_the_instance_is_newer() {
        let root = temp_root("capture");
        let doomed = root.join("instances/doomed");
        write_options(&doomed.join(OPTIONS_FILE), "latest", 60);
        write_options(&root.join(MIRROR_FILE), "older", 600);

        capture_instance(&root, &doomed).unwrap();
        assert_eq!(read(&root.join(MIRROR_FILE)), "latest");

        // A second instance with older options must not regress the mirror.
        let stale = root.join("instances/stale");
        write_options(&stale.join(OPTIONS_FILE), "ancient", 6000);
        capture_instance(&root, &stale).unwrap();
        assert_eq!(read(&root.join(MIRROR_FILE)), "latest");
    }

    #[test]
    fn capture_without_an_options_file_is_a_no_op() {
        let root = temp_root("capture-none");
        let bare = root.join("instances/bare");
        fs::create_dir_all(&bare).unwrap();

        capture_instance(&root, &bare).unwrap();

        assert!(!root.join(MIRROR_FILE).exists());
    }

    #[test]
    fn a_captured_old_instance_never_outranks_a_fresher_one() {
        // Copies preserve the source mtime, so uninstalling a long-unused
        // instance can't launder its stale options into the "newest" slot.
        let root = temp_root("no-laundering");
        let daily = root.join("instances/daily");
        let january = root.join("instances/january");
        write_options(&daily.join(OPTIONS_FILE), "current", 60);
        write_options(&january.join(OPTIONS_FILE), "ancient", 6000);

        capture_instance(&root, &january).unwrap();
        fs::remove_dir_all(&january).unwrap();
        sync_into_instance(&root, &daily).unwrap();

        assert_eq!(read(&daily.join(OPTIONS_FILE)), "current");
        assert_eq!(read(&root.join(MIRROR_FILE)), "current");
    }

    #[test]
    fn relaunch_with_nothing_changed_copies_nothing() {
        let root = temp_root("steady");
        let target = root.join("instances/target");
        write_options(&target.join(OPTIONS_FILE), "settled", 60);

        sync_into_instance(&root, &target).unwrap();
        let target_time = modified(&target.join(OPTIONS_FILE)).unwrap();
        let mirror_time = modified(&root.join(MIRROR_FILE)).unwrap();
        // The mirror carries the game's own write time, not the copy time.
        assert_eq!(mirror_time, target_time);

        // Second launch: both stamps already current — nothing is rewritten.
        sync_into_instance(&root, &target).unwrap();
        assert_eq!(modified(&target.join(OPTIONS_FILE)).unwrap(), target_time);
        assert_eq!(modified(&root.join(MIRROR_FILE)).unwrap(), mirror_time);
    }
}

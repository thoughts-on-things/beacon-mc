//! Beacon Launcher native shell.
//!
//! A Tauri v2 window hosting the Vite/React frontend, the `beacon://` deep-link
//! plugin, the http plugin (CORS-exempt metadata fetches), the native macOS
//! menu, and the launch engine's native ports (`instance`/`java`/`launch`):
//! `@beacon/launch` runs in the webview and drives a real install + JVM spawn
//! through these commands. Microsoft auth lands in a follow-up (issue #178).

use serde::Serialize;
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::Emitter;
use tauri::Manager;

mod auth;
mod beacon_session;
mod game_options;
mod instance;
mod java;
mod launch;
mod library;
mod loader_installer;
mod server_list;
mod settings;

/// Reports the host OS to the frontend. Exercises the command bridge and lets
/// the UI pick the native idiom (`os-mac` / `os-win` / `os-gnome`).
#[tauri::command]
fn launcher_platform() -> String {
    std::env::consts::OS.to_string()
}

/// The host target in the engine's vocabulary (Mojang os/arch tokens), so the
/// `VersionResolver` picks the right natives + library rules. The webview has no
/// `process`, so it can't detect this itself.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LauncherTarget {
    os: String,
    arch: String,
}

/// Whether this process runs with MSIX **package identity** — i.e. it was
/// installed from the Microsoft Store (or sideloaded as a package) rather than
/// from the standalone NSIS installer. `Package::Current()` succeeds only for a
/// packaged process, so this is the canonical signal. Non-Windows builds are
/// never packaged.
#[cfg(target_os = "windows")]
fn running_with_package_identity() -> bool {
    use windows::ApplicationModel::Package;
    Package::Current().is_ok()
}

#[cfg(not(target_os = "windows"))]
fn running_with_package_identity() -> bool {
    false
}

/// Whether self-update can work for THIS install. A Microsoft Store (MSIX) build
/// updates through the Store, and Tauri's in-place updater can't replace a
/// packaged binary, so packaged builds report `false` (the in-app update banner
/// + Settings control then hide themselves, and Settings shows "managed by the
/// installed app"). On Linux the Tauri updater only supports AppImage (a .deb
/// updates through re-download / the package manager), and the AppImage runtime
/// exports `APPIMAGE` with the bundle path. Everywhere else the standalone app
/// self-updates.
#[tauri::command]
fn updater_supported() -> bool {
    if running_with_package_identity() {
        return false;
    }
    if cfg!(target_os = "linux") {
        std::env::var_os("APPIMAGE").is_some()
    } else {
        true
    }
}

#[tauri::command]
fn launcher_target() -> LauncherTarget {
    let os = match std::env::consts::OS {
        "macos" => "osx",
        "windows" => "windows",
        other => other, // "linux"
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        "x86" => "x86",
        other => other,
    };
    LauncherTarget {
        os: os.to_string(),
        arch: arch.to_string(),
    }
}

/// Build the native application menu. Mostly standard predefined items, so the
/// system shortcuts behave natively (⌘Q to quit, ⌘C/⌘V in the search fields,
/// the Window controls). The one custom item is `Settings… ⌘,`, which has no
/// native default — it emits `menu:preferences` for the frontend to route to
/// the Settings screen, mirroring the sidebar.
fn build_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let preferences = MenuItemBuilder::with_id("preferences", "Settings…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;

    // macOS shows the first submenu as the bold app menu (titled by the app).
    let app_menu = SubmenuBuilder::new(app, "Beacon Launcher")
        .about(None)
        .separator()
        .item(&preferences)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    // Standard text editing, so the search fields get native undo/clipboard.
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .close_window()
        .build()?;

    MenuBuilder::new(app)
        .items(&[&app_menu, &edit_menu, &window_menu])
        .build()
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn apply_native_window_material(app: &tauri::App) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "macos")]
        {
            use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};

            let _ = apply_vibrancy(
                &window,
                NSVisualEffectMaterial::HudWindow,
                Some(NSVisualEffectState::Active),
                Some(16.0),
            );
        }

        #[cfg(target_os = "windows")]
        {
            use window_vibrancy::apply_mica;

            let _ = apply_mica(&window, Some(true));
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn apply_native_window_material(_app: &tauri::App) {}

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        // Must be the first plugin registered. With the `deep-link` feature,
        // Windows/Linux beacon:// activations are forwarded to the primary
        // process before this callback runs; the React listener then routes the
        // Play URL through the existing flow.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main_window(app);
        }));
    }

    builder
        .setup(|app| {
            apply_native_window_material(app);
            Ok(())
        })
        // `beacon://play/<loadout>` deep links from the web Play button.
        .plugin(tauri_plugin_deep_link::init())
        // Self-update: checks Atlas's signed update feed (tauri.conf.json
        // updater endpoint + pubkey), downloads + verifies, and stages a new
        // bundle. The frontend drives the check/apply (see src/lib/updater.ts).
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Restart the app to apply a staged update.
        .plugin(tauri_plugin_process::init())
        // Cross-origin fetch of the Atlas directory, loadout manifests, and the
        // Mojang/Fabric version metadata (no Vite proxy in a built app); scoped
        // in capabilities/default.json.
        .plugin(tauri_plugin_http::init())
        // Tracks spawned game processes for launch_wait.
        .manage(launch::LaunchState::default())
        // Holds the in-flight device-code sign-in between start and poll.
        .manage(auth::AuthState::default())
        .invoke_handler(tauri::generate_handler![
            launcher_platform,
            launcher_target,
            updater_supported,
            instance::instance_dir,
            instance::instance_list,
            instance::instance_fetch,
            instance::instance_remove,
            instance::instance_delete,
            instance::instance_clear_cache,
            instance::reveal_instance_dir,
            game_options::game_options_sync,
            server_list::server_list_seed,
            java::java_ensure,
            loader_installer::loader_install,
            launch::launch_spawn,
            launch::launch_wait,
            launch::launch_kill,
            launch::launch_log_tail,
            settings::settings_read,
            settings::settings_write,
            library::library_read,
            library::library_write,
            settings::data_dir,
            settings::reveal_data_dir,
            settings::remove_all_data,
            auth::auth_device_start,
            auth::auth_device_poll,
            auth::auth_acquire_access_token,
            auth::auth_has_token,
            auth::auth_sign_out,
            auth::open_external,
            beacon_session::beacon_session_get,
            beacon_session::beacon_session_set,
            beacon_session::beacon_session_clear,
        ])
        // Replace Tauri's default menu (drops the empty File/View stubs).
        .menu(build_menu)
        // `Settings… ⌘,` routes to the in-app Settings screen, like the sidebar.
        .on_menu_event(|app, event| {
            if event.id() == "preferences" {
                let _ = app.emit("menu:preferences", ());
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running the Beacon Launcher");
}

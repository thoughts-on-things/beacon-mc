//! Native `JavaProvider` port for `@beacon/launch`.
//!
//! Two modes, picked by the user's "Java runtime" setting:
//! - **system** — discover a JRE already on the machine (JAVA_HOME, PATH, and on
//!   macOS `/usr/libexec/java_home`) matching the exact major the version JSON
//!   requires; error if none.
//! - **bundled** — use a tested runtime under `<app data>/runtimes/<major>`,
//!   downloading it from Adoptium (sha256-verified) the first time. This is what
//!   makes "one-click play" hold for users without the right JDK.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::instance::http_client;

/// The `java` executable name for the host.
fn java_exe() -> &'static str {
    if cfg!(windows) {
        "java.exe"
    } else {
        "java"
    }
}

/// Parse the major version from a `java -version` banner. Handles both the
/// legacy `1.8.0_x` scheme (-> 8) and the modern `17` / `21.0.2` scheme.
fn parse_java_major(output: &str) -> Option<u32> {
    let start = output.find("version \"")? + "version \"".len();
    let rest = &output[start..];
    let end = rest.find('"')?;
    let version = &rest[..end];

    let mut parts = version.split(['.', '_', '-', '+']);
    let first = parts.next()?;
    if first == "1" {
        parts.next()?.parse().ok()
    } else {
        first.parse().ok()
    }
}

/// Run `<java> -version` and return its banner (Java prints it to stderr).
fn version_banner(java: &str) -> Option<String> {
    let output = Command::new(java).arg("-version").output().ok()?;
    if !output.status.success() && output.stderr.is_empty() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stderr).into_owned())
}

/// True when `java` runs and reports exactly `major`.
fn java_is_major(java: &Path, major: u32) -> bool {
    version_banner(&java.to_string_lossy()).and_then(|b| parse_java_major(&b)) == Some(major)
}

/// Candidate system `java` paths, most specific first.
fn candidates(major: u32) -> Vec<String> {
    let mut out = Vec::new();

    if let Ok(home) = std::env::var("JAVA_HOME") {
        let path = PathBuf::from(home).join("bin").join(java_exe());
        out.push(path.to_string_lossy().into_owned());
    }

    // macOS keeps installed JDKs registered; ask for the exact major.
    #[cfg(target_os = "macos")]
    if let Ok(output) = Command::new("/usr/libexec/java_home")
        .args(["-v", &major.to_string(), "-F"])
        .output()
    {
        if output.status.success() {
            let home = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !home.is_empty() {
                out.push(format!("{home}/bin/{}", java_exe()));
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = major;

    // Whatever is on PATH, last.
    out.push(java_exe().to_string());
    out
}

/// Find a system `java` whose major version equals `major`, or `None`.
fn find_java(major: u32) -> Option<String> {
    for candidate in candidates(major) {
        if let Some(banner) = version_banner(&candidate) {
            if parse_java_major(&banner) == Some(major) {
                return Some(candidate);
            }
        }
    }
    None
}

/* ── Bundled runtime (Adoptium Temurin) ──────────────────────────────── */

/// Adoptium's os token for the host (NOT Mojang's — `mac`, not `osx`).
fn map_adoptium_os(os: &str) -> &str {
    match os {
        "macos" => "mac",
        other => other, // "windows" / "linux"
    }
}

/// Adoptium's architecture token for the host.
fn map_adoptium_arch(arch: &str) -> &str {
    match arch {
        "x86_64" => "x64",
        "aarch64" => "aarch64",
        "x86" => "x86",
        other => other,
    }
}

/// The "latest GA JRE" assets query for a major version + platform.
fn adoptium_assets_url(major: u32, os: &str, arch: &str) -> String {
    format!(
        "https://api.adoptium.net/v3/assets/latest/{major}/hotspot\
         ?image_type=jre&os={os}&architecture={arch}&vendor=eclipse"
    )
}

#[derive(Deserialize)]
struct AdoptiumAsset {
    binary: AdoptiumBinary,
}
#[derive(Deserialize)]
struct AdoptiumBinary {
    package: AdoptiumPackage,
}
#[derive(Deserialize)]
struct AdoptiumPackage {
    link: String,
    name: String,
    #[serde(default)]
    checksum: Option<String>,
}

/// Locate the `java` binary inside an extracted runtime tree (the Adoptium
/// layout nests it under a versioned dir, and macOS adds `Contents/Home`).
fn find_java_binary(root: &Path) -> Option<PathBuf> {
    let exe = java_exe();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if file_type.is_dir() {
                stack.push(path);
            } else if path.file_name().map(|n| n == exe).unwrap_or(false)
                && path
                    .parent()
                    .and_then(|p| p.file_name())
                    .map(|n| n == "bin")
                    .unwrap_or(false)
            {
                return Some(path);
            }
        }
    }
    None
}

fn extract_tar_gz(bytes: &[u8], dest: &Path) -> Result<(), String> {
    let decoder = flate2::read::GzDecoder::new(io::Cursor::new(bytes));
    // unpack() preserves each entry's unix mode, so the bin/* exec bits survive.
    tar::Archive::new(decoder)
        .unpack(dest)
        .map_err(|e| format!("extract tar.gz: {e}"))
}

fn extract_zip(bytes: &[u8], dest: &Path) -> Result<(), String> {
    let mut archive =
        zip::ZipArchive::new(io::Cursor::new(bytes)).map_err(|e| format!("read zip: {e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| format!("zip entry: {e}"))?;
        let Some(name) = entry.enclosed_name() else {
            continue;
        };
        let out = dest.join(name);
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(|e| format!("create {}: {e}", out.display()))?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
        }
        let mut sink =
            fs::File::create(&out).map_err(|e| format!("write {}: {e}", out.display()))?;
        io::copy(&mut entry, &mut sink).map_err(|e| format!("extract {}: {e}", out.display()))?;
    }
    Ok(())
}

/// Ensure a managed runtime for `major` exists under the app data dir, returning
/// its `java` path. Reuses a cached runtime; otherwise downloads, verifies, and
/// extracts atomically (tmp dir then rename).
async fn ensure_bundled(app: &tauri::AppHandle, major: u32) -> Result<String, String> {
    let runtimes = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?
        .join("runtimes");
    let dest = runtimes.join(major.to_string());

    // Cache hit: a previously-extracted runtime of the right major.
    if let Some(java) = find_java_binary(&dest) {
        if java_is_major(&java, major) {
            return Ok(java.to_string_lossy().into_owned());
        }
    }

    // Resolve the latest GA JRE for this platform.
    let url = adoptium_assets_url(major, adoptium_os(), adoptium_arch());
    let body = http_client()
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("query Adoptium: {e}"))?
        // A 404 is Adoptium's "no such build" answer (no JRE of that major for
        // this os/arch); report the status rather than failing to parse its body.
        .error_for_status()
        .map_err(|e| format!("look up Adoptium JRE {major}: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("read Adoptium response: {e}"))?;
    let assets: Vec<AdoptiumAsset> =
        serde_json::from_slice(&body).map_err(|e| format!("parse Adoptium response: {e}"))?;
    let package = assets
        .into_iter()
        .next()
        .ok_or_else(|| format!("no Adoptium JRE {major} for this platform"))?
        .binary
        .package;

    let bytes = http_client()
        .get(&package.link)
        .send()
        .await
        .map_err(|e| format!("download Java: {e}"))?
        .error_for_status()
        .map_err(|e| format!("download Java: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("read Java download: {e}"))?;

    if let Some(expected) = &package.checksum {
        let got = hex::encode(Sha256::digest(&bytes));
        if !got.eq_ignore_ascii_case(expected) {
            return Err("downloaded Java failed checksum verification".into());
        }
    }

    // Extract into a temp dir, then swap it in, so an interrupted download never
    // looks like a valid runtime. Extraction is blocking — keep it off the async
    // runtime.
    let tmp = runtimes.join(format!("{major}.tmp"));
    let is_zip = package.name.ends_with(".zip");
    let tmp_for_job = tmp.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let _ = fs::remove_dir_all(&tmp_for_job);
        fs::create_dir_all(&tmp_for_job).map_err(|e| format!("create temp dir: {e}"))?;
        if is_zip {
            extract_zip(&bytes, &tmp_for_job)
        } else {
            extract_tar_gz(&bytes, &tmp_for_job)
        }
    })
    .await
    .map_err(|e| format!("extract task: {e}"))??;

    let _ = fs::remove_dir_all(&dest);
    fs::create_dir_all(&runtimes).map_err(|e| format!("create runtimes dir: {e}"))?;
    fs::rename(&tmp, &dest).map_err(|e| format!("install runtime: {e}"))?;

    let java = find_java_binary(&dest)
        .ok_or_else(|| "no java binary in the downloaded runtime".to_string())?;
    if !java_is_major(&java, major) {
        return Err(format!("downloaded Java is not version {major}"));
    }
    Ok(java.to_string_lossy().into_owned())
}

fn adoptium_os() -> &'static str {
    map_adoptium_os(std::env::consts::OS)
}
fn adoptium_arch() -> &'static str {
    map_adoptium_arch(std::env::consts::ARCH)
}

/// Resolve a `java` for the requested major (`JavaProvider.ensure`).
/// `prefer_bundled` follows the user's "Java runtime" setting.
#[tauri::command]
pub async fn java_ensure(
    app: tauri::AppHandle,
    major: u32,
    prefer_bundled: bool,
) -> Result<String, String> {
    if prefer_bundled {
        ensure_bundled(&app, major).await
    } else {
        find_java(major).ok_or_else(|| {
            format!(
                "No Java {major} found on this system. Switch the Java runtime to \
                 \u{201c}Bundled\u{201d} in Settings to download one automatically, or install a \
                 JDK {major} (e.g. Eclipse Temurin) / set JAVA_HOME."
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_modern_and_legacy_banners() {
        assert_eq!(
            parse_java_major("openjdk version \"21.0.2\" 2024-01-16"),
            Some(21)
        );
        assert_eq!(parse_java_major("java version \"1.8.0_392\""), Some(8));
        assert_eq!(
            parse_java_major("openjdk version \"17\" 2021-09-14"),
            Some(17)
        );
        assert_eq!(
            parse_java_major("openjdk version \"11.0.21\" 2023-10-17 LTS"),
            Some(11)
        );
    }

    #[test]
    fn rejects_unparseable() {
        assert_eq!(parse_java_major("no version here"), None);
        assert_eq!(parse_java_major("version \"oops\""), None);
    }

    #[test]
    fn adoptium_tokens_are_not_mojang_tokens() {
        assert_eq!(map_adoptium_os("macos"), "mac");
        assert_eq!(map_adoptium_os("linux"), "linux");
        assert_eq!(map_adoptium_arch("x86_64"), "x64");
        assert_eq!(map_adoptium_arch("aarch64"), "aarch64");
    }

    #[test]
    fn assets_url_pins_jre_and_platform() {
        let url = adoptium_assets_url(21, "mac", "aarch64");
        assert!(url.contains("/v3/assets/latest/21/hotspot"));
        assert!(url.contains("image_type=jre"));
        assert!(url.contains("os=mac"));
        assert!(url.contains("architecture=aarch64"));
    }

    #[test]
    fn parses_adoptium_asset_list() {
        let json = r#"[{"binary":{"package":{
            "link":"https://example/jre.tar.gz","name":"OpenJDK21U-jre.tar.gz",
            "checksum":"abc123"}}}]"#;
        let assets: Vec<AdoptiumAsset> = serde_json::from_str(json).unwrap();
        let pkg = &assets[0].binary.package;
        assert_eq!(pkg.link, "https://example/jre.tar.gz");
        assert!(pkg.name.ends_with(".tar.gz"));
        assert_eq!(pkg.checksum.as_deref(), Some("abc123"));
    }

    #[test]
    fn finds_nested_java_binary() {
        let base = std::env::temp_dir().join("beacon-java-find-test");
        let bin = base.join("jdk-21-jre/Contents/Home/bin");
        fs::create_dir_all(&bin).unwrap();
        let java = bin.join(java_exe());
        fs::write(&java, b"#!/bin/sh\n").unwrap();
        assert_eq!(find_java_binary(&base), Some(java));
        let _ = fs::remove_dir_all(&base);
    }
}

//! Official Forge/NeoForge client installer support.
//!
//! Fabric and Quilt resolve from metadata. Forge-family loaders ship installer
//! jars that run binary-patching processors and write a launcher version
//! profile. This module keeps that execution native and fenced into one Beacon
//! instance: the frontend may request only the official installer derived from
//! `(loader, minecraftVersion, loaderVersion)`, and the jar is SHA-1 checked
//! before Java is allowed to execute it.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Deserialize;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};

use crate::instance::{instance_root, safe_join};

const NEOFORGE_MAVEN: &str = "https://maven.neoforged.net/releases";
const FORGE_MAVEN: &str = "https://maven.minecraftforge.net";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoaderInstallerSpecDto {
    loader: String,
    minecraft_version: String,
    loader_version: String,
    version_id: String,
    artifact: InstallerArtifactDto,
    profile_path: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallerArtifactDto {
    kind: String,
    path: String,
    url: String,
    sha1: Option<String>,
}

fn trim_loader_prefix<'a>(loader: &str, version: &'a str) -> &'a str {
    let prefix = format!("{loader}-");
    version.strip_prefix(&prefix).unwrap_or(version)
}

fn forge_build_version<'a>(minecraft_version: &str, loader_version: &'a str) -> &'a str {
    let full_prefix = format!("{minecraft_version}-forge-");
    if let Some(build) = loader_version.strip_prefix(&full_prefix) {
        return build;
    }
    let mc_prefix = format!("{minecraft_version}-");
    loader_version
        .strip_prefix(&mc_prefix)
        .unwrap_or(loader_version)
}

fn installer_maven_version(spec: &LoaderInstallerSpecDto) -> String {
    if spec.loader == "neoforge" {
        trim_loader_prefix(&spec.loader, spec.loader_version.trim()).to_string()
    } else {
        format!(
            "{}-{}",
            spec.minecraft_version.trim(),
            forge_build_version(&spec.minecraft_version, spec.loader_version.trim())
        )
    }
}

fn installed_version_id(spec: &LoaderInstallerSpecDto) -> String {
    if spec.loader == "neoforge" {
        format!(
            "neoforge-{}",
            trim_loader_prefix(&spec.loader, spec.loader_version.trim())
        )
    } else {
        format!(
            "{}-forge-{}",
            spec.minecraft_version.trim(),
            forge_build_version(&spec.minecraft_version, spec.loader_version.trim())
        )
    }
}

fn maven_path(name: &str) -> String {
    let mut at = name.splitn(2, '@');
    let coords = at.next().unwrap_or(name);
    let ext = at.next().unwrap_or("jar");
    let parts: Vec<&str> = coords.split(':').collect();
    let group = parts.first().copied().unwrap_or("");
    let artifact = parts.get(1).copied().unwrap_or("");
    let version = parts.get(2).copied().unwrap_or("");
    let classifier = parts.get(3).copied();
    let file = if let Some(classifier) = classifier {
        format!("{artifact}-{version}-{classifier}.{ext}")
    } else {
        format!("{artifact}-{version}.{ext}")
    };
    format!("{}/{artifact}/{version}/{file}", group.replace('.', "/"))
}

fn expected_installer_url(spec: &LoaderInstallerSpecDto) -> Result<String, String> {
    let version = installer_maven_version(spec);
    let (base, coordinate) = match spec.loader.as_str() {
        "neoforge" => (
            NEOFORGE_MAVEN,
            format!("net.neoforged:neoforge:{version}:installer"),
        ),
        "forge" => (
            FORGE_MAVEN,
            format!("net.minecraftforge:forge:{version}:installer"),
        ),
        other => return Err(format!("unsupported installer loader: {other}")),
    };
    Ok(format!("{base}/{}", maven_path(&coordinate)))
}

fn file_name_from_url(url: &str) -> Result<&str, String> {
    url.rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("installer url has no file name: {url}"))
}

fn expected_installer_path(spec: &LoaderInstallerSpecDto) -> Result<String, String> {
    let url = expected_installer_url(spec)?;
    Ok(format!(
        "installers/{}/{}",
        spec.loader,
        file_name_from_url(&url)?
    ))
}

fn validate_spec(spec: &LoaderInstallerSpecDto) -> Result<(), String> {
    let expected_id = installed_version_id(spec);
    if spec.version_id != expected_id {
        return Err(format!(
            "installer version id mismatch: expected {expected_id}, got {}",
            spec.version_id
        ));
    }
    let expected_profile = format!("versions/{expected_id}/{expected_id}.json");
    if spec.profile_path != expected_profile {
        return Err(format!(
            "installer profile path mismatch: expected {expected_profile}, got {}",
            spec.profile_path
        ));
    }
    let expected_url = expected_installer_url(spec)?;
    if spec.artifact.url != expected_url {
        return Err("installer URL did not match the official Maven coordinate".into());
    }
    let expected_path = expected_installer_path(spec)?;
    if spec.artifact.path != expected_path {
        return Err(format!(
            "installer path mismatch: expected {expected_path}, got {}",
            spec.artifact.path
        ));
    }
    if spec.artifact.kind != "installer" {
        return Err("installer artifact kind mismatch".into());
    }
    let sha1 = spec
        .artifact
        .sha1
        .as_deref()
        .ok_or_else(|| "installer SHA-1 is required".to_string())?;
    if !is_sha1(sha1) {
        return Err("installer SHA-1 is malformed".into());
    }
    Ok(())
}

fn is_sha1(value: &str) -> bool {
    value.len() == 40 && value.chars().all(|c| c.is_ascii_hexdigit())
}

fn verify_installer_hash(path: &Path, expected: &str) -> Result<(), String> {
    let bytes = fs::read(path).map_err(|e| format!("read installer {}: {e}", path.display()))?;
    let got = hex::encode(Sha1::digest(&bytes));
    if !got.eq_ignore_ascii_case(expected) {
        return Err("installer SHA-1 mismatch".into());
    }
    Ok(())
}

fn read_profile(root: &Path, spec: &LoaderInstallerSpecDto) -> Result<Value, String> {
    let path = safe_join(root, &spec.profile_path)?;
    let text = fs::read_to_string(&path)
        .map_err(|e| format!("read generated profile {}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("parse generated loader profile: {e}"))
}

fn profile_matches(profile: &Value, spec: &LoaderInstallerSpecDto) -> bool {
    profile.get("id").and_then(Value::as_str) == Some(spec.version_id.as_str())
        && profile.get("mainClass").and_then(Value::as_str).is_some()
        && profile
            .get("inheritsFrom")
            .and_then(Value::as_str)
            .map(|v| v == spec.minecraft_version)
            .unwrap_or(true)
}

fn profile_libraries_present(root: &Path, profile: &Value) -> bool {
    let Some(libraries) = profile.get("libraries").and_then(Value::as_array) else {
        return false;
    };
    libraries.iter().all(|lib| {
        let Some(name) = lib.get("name").and_then(Value::as_str) else {
            return false;
        };
        root.join("libraries").join(maven_path(name)).is_file()
    })
}

fn installed_profile_ready(
    root: &Path,
    spec: &LoaderInstallerSpecDto,
) -> Result<Option<Value>, String> {
    let profile_path = safe_join(root, &spec.profile_path)?;
    if !profile_path.is_file() {
        return Ok(None);
    }
    let profile = read_profile(root, spec)?;
    if profile_matches(&profile, spec) && profile_libraries_present(root, &profile) {
        Ok(Some(profile))
    } else {
        Ok(None)
    }
}

fn ensure_launcher_profiles(root: &Path) -> Result<(), String> {
    let path = root.join("launcher_profiles.json");
    if let Ok(text) = fs::read_to_string(&path) {
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            if value.get("profiles").and_then(Value::as_object).is_some() {
                return Ok(());
            }
        }
    }
    let minimal = json!({ "profiles": {}, "version": 3 });
    fs::write(&path, serde_json::to_vec_pretty(&minimal).unwrap())
        .map_err(|e| format!("write launcher_profiles.json: {e}"))
}

fn run_installer(
    root: &Path,
    java_path: &str,
    installer: &Path,
    spec: &LoaderInstallerSpecDto,
) -> Result<(), String> {
    let logs = root.join("logs");
    fs::create_dir_all(&logs).map_err(|e| format!("create logs dir: {e}"))?;
    let log_path = logs.join(format!("{}-installer.log", spec.loader));
    let stdout = fs::File::create(&log_path)
        .map_err(|e| format!("create installer log {}: {e}", log_path.display()))?;
    let stderr = stdout
        .try_clone()
        .map_err(|e| format!("open installer log stderr: {e}"))?;

    let mut cmd = Command::new(java_path);
    cmd.arg("-jar")
        .arg(installer)
        .arg("--installClient")
        .arg(root)
        .current_dir(root)
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr));

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let status = cmd
        .status()
        .map_err(|e| format!("run {} installer: {e}", spec.loader))?;
    if !status.success() {
        return Err(format!(
            "{} installer failed with status {}. See {}",
            spec.loader,
            status,
            log_path.display()
        ));
    }
    Ok(())
}

/// Run the official Forge/NeoForge installer if needed, then return its
/// generated launcher version profile.
#[tauri::command]
pub async fn loader_install(
    app: tauri::AppHandle,
    loadout_id: String,
    java_path: String,
    spec: LoaderInstallerSpecDto,
) -> Result<Value, String> {
    validate_spec(&spec)?;
    let java = PathBuf::from(&java_path);
    if !java.is_file() {
        return Err(format!("java runtime not found: {java_path}"));
    }

    let root = instance_root(&app, &loadout_id)?;
    let installer = safe_join(&root, &spec.artifact.path)?;
    if !installer.is_file() {
        return Err(format!(
            "installer was not downloaded: {}",
            spec.artifact.path
        ));
    }
    verify_installer_hash(
        &installer,
        spec.artifact.sha1.as_deref().expect("validated sha1"),
    )?;

    if let Some(profile) = installed_profile_ready(&root, &spec)? {
        return Ok(profile);
    }

    let run_root = root.clone();
    let run_java = java_path.clone();
    let run_installer_path = installer.clone();
    let run_spec = spec.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        ensure_launcher_profiles(&run_root)?;
        run_installer(&run_root, &run_java, &run_installer_path, &run_spec)
    })
    .await
    .map_err(|e| format!("join loader installer task: {e}"))??;
    let profile = read_profile(&root, &spec)?;
    if !profile_matches(&profile, &spec) {
        return Err("generated loader profile did not match the requested loader".into());
    }
    Ok(profile)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(loader: &str, mc: &str, loader_version: &str) -> LoaderInstallerSpecDto {
        let mut s = LoaderInstallerSpecDto {
            loader: loader.into(),
            minecraft_version: mc.into(),
            loader_version: loader_version.into(),
            version_id: String::new(),
            artifact: InstallerArtifactDto {
                kind: "installer".into(),
                path: String::new(),
                url: String::new(),
                sha1: Some("a".repeat(40)),
            },
            profile_path: String::new(),
        };
        s.version_id = installed_version_id(&s);
        s.artifact.url = expected_installer_url(&s).unwrap();
        s.artifact.path = expected_installer_path(&s).unwrap();
        s.profile_path = format!("versions/{}/{}.json", s.version_id, s.version_id);
        s
    }

    #[test]
    fn derives_neoforge_coordinate() {
        let spec = spec("neoforge", "1.21.1", "21.1.172");
        assert_eq!(spec.version_id, "neoforge-21.1.172");
        assert_eq!(
            spec.artifact.url,
            "https://maven.neoforged.net/releases/net/neoforged/neoforge/21.1.172/neoforge-21.1.172-installer.jar"
        );
    }

    #[test]
    fn derives_forge_coordinate_from_build_only_version() {
        let spec = spec("forge", "1.21.1", "52.1.0");
        assert_eq!(spec.version_id, "1.21.1-forge-52.1.0");
        assert_eq!(
            spec.artifact.url,
            "https://maven.minecraftforge.net/net/minecraftforge/forge/1.21.1-52.1.0/forge-1.21.1-52.1.0-installer.jar"
        );
    }

    #[test]
    fn maven_path_handles_classifier_and_extension() {
        assert_eq!(
            maven_path("net.minecraftforge:forge:1.21.1-52.1.0:client"),
            "net/minecraftforge/forge/1.21.1-52.1.0/forge-1.21.1-52.1.0-client.jar"
        );
        assert_eq!(
            maven_path("de.oceanlabs.mcp:mcp_config:1.21.1-20240808.132146@zip"),
            "de/oceanlabs/mcp/mcp_config/1.21.1-20240808.132146/mcp_config-1.21.1-20240808.132146.zip"
        );
    }
}

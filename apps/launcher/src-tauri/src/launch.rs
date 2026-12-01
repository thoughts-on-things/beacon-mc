//! Native `ProcessSpawner` port for `@beacon/launch`.
//!
//! Spawns the JVM and keeps the `Child` in app state keyed by an id, so the
//! frontend's `LaunchHandle.wait()` maps to a second command that awaits exit.
//! The jvm args already carry `-cp <classpath>` (the engine substitutes it), so
//! the spawned command is `<java> <jvmArgs> <mainClass> <gameArgs>` — the
//! classpath is NOT re-added here.
//!
//! The child's stdout/stderr are captured: each line is streamed to the webview
//! as a `launch-log` event, kept in a bounded in-memory tail (`launch_log_tail`
//! serves late subscribers and the crash screen), and appended to
//! `<gameDir>/logs/beacon-launcher.log` — that file is what makes "the game
//! exited instantly" diagnosable, because JVM-level failures (module resolution
//! conflicts, classpath errors) die before the game ever writes its own
//! `logs/latest.log`.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::Emitter;

/// Lines kept per launch for `launch_log_tail`. Enough to hold a full boot +
/// crash report without growing unbounded over a long play session.
const LOG_TAIL_LINES: usize = 1000;

/// The JVM invocation. Mirrors the engine's `LaunchSpec` (`classpath` is carried
/// for the host's reference but lives inside `jvm_args` as `-cp`, so it isn't
/// added to the command line again).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchSpecDto {
    java_path: String,
    main_class: String,
    #[serde(default)]
    jvm_args: Vec<String>,
    #[serde(default)]
    game_args: Vec<String>,
    game_dir: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnedDto {
    id: u64,
    pid: u32,
}

/// One `launch-log` event: a single output line from a spawned JVM.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LaunchLogEvent {
    id: u64,
    /// "stdout" | "stderr".
    stream: &'static str,
    line: String,
}

type LogTail = Arc<Mutex<VecDeque<String>>>;

/// Running children + per-launch log tails. Children are reaped by
/// `launch_wait`; tails outlive the process so the crash screen can read them.
#[derive(Default)]
pub struct LaunchState {
    children: Mutex<HashMap<u64, Child>>,
    logs: Mutex<HashMap<u64, LogTail>>,
    next_id: AtomicU64,
}

/// `<java> <jvmArgs> <mainClass> <gameArgs>`.
fn build_args(spec: &LaunchSpecDto) -> Vec<String> {
    let mut args = spec.jvm_args.clone();
    args.push(spec.main_class.clone());
    args.extend(spec.game_args.iter().cloned());
    args
}

/// Append a line to a bounded tail, dropping the oldest once full.
fn push_tail(tail: &Mutex<VecDeque<String>>, line: &str) {
    if let Ok(mut buf) = tail.lock() {
        if buf.len() >= LOG_TAIL_LINES {
            buf.pop_front();
        }
        buf.push_back(line.to_string());
    }
}

fn spawn_process(spec: &LaunchSpecDto) -> std::io::Result<Child> {
    let mut cmd = Command::new(&spec.java_path);
    cmd.args(build_args(spec))
        .current_dir(&spec.game_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // The launcher is a GUI-subsystem app (no console of its own); spawning the
    // console-subsystem `java.exe` on Windows would otherwise pop a stray black
    // console window that lingers for the whole game session. CREATE_NO_WINDOW
    // suppresses it while keeping the process in-session.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn()
}

/// The per-launch capture log, truncated on each spawn. Best-effort: a launch
/// must never fail because its log file couldn't be created.
fn open_capture_log(game_dir: &str) -> Option<fs::File> {
    let logs = Path::new(game_dir).join("logs");
    fs::create_dir_all(&logs).ok()?;
    fs::File::create(logs.join("beacon-launcher.log")).ok()
}

/// Stream one stdio pipe: tail + file + a `launch-log` event per line.
fn pump_output(
    reader: impl BufRead + Send + 'static,
    stream: &'static str,
    id: u64,
    tail: LogTail,
    file: Option<Arc<Mutex<fs::File>>>,
    app: tauri::AppHandle,
) {
    std::thread::spawn(move || {
        for line in reader.lines() {
            let Ok(line) = line else { break };
            push_tail(&tail, &line);
            if let Some(file) = &file {
                if let Ok(mut f) = file.lock() {
                    let _ = writeln!(f, "{line}");
                }
            }
            let _ = app.emit("launch-log", LaunchLogEvent { id, stream, line });
        }
    });
}

/// Spawn the JVM (`ProcessSpawner.spawn`); returns a handle id + the OS pid.
#[tauri::command]
pub fn launch_spawn(
    app: tauri::AppHandle,
    state: tauri::State<'_, LaunchState>,
    spec: LaunchSpecDto,
) -> Result<SpawnedDto, String> {
    let mut child = spawn_process(&spec).map_err(|e| format!("spawn {}: {e}", spec.java_path))?;
    let pid = child.id();
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);

    let tail: LogTail = Arc::new(Mutex::new(VecDeque::new()));
    state
        .logs
        .lock()
        .map_err(|_| "launch state poisoned".to_string())?
        .insert(id, tail.clone());

    let file = open_capture_log(&spec.game_dir).map(|f| Arc::new(Mutex::new(f)));
    if let Some(stdout) = child.stdout.take() {
        pump_output(
            BufReader::new(stdout),
            "stdout",
            id,
            tail.clone(),
            file.clone(),
            app.clone(),
        );
    }
    if let Some(stderr) = child.stderr.take() {
        pump_output(BufReader::new(stderr), "stderr", id, tail, file, app);
    }

    state
        .children
        .lock()
        .map_err(|_| "launch state poisoned".to_string())?
        .insert(id, child);
    Ok(SpawnedDto { id, pid })
}

/// Await a spawned JVM's exit (`LaunchHandle.wait`); returns its exit code, or
/// -1 for an unknown id / signal-terminated process. Polls `try_wait` rather
/// than holding the `Child`, so `launch_kill` can reach the process meanwhile.
#[tauri::command]
pub async fn launch_wait(state: tauri::State<'_, LaunchState>, id: u64) -> Result<i32, String> {
    loop {
        {
            let mut children = state
                .children
                .lock()
                .map_err(|_| "launch state poisoned".to_string())?;
            let Some(child) = children.get_mut(&id) else {
                return Ok(-1);
            };
            match child.try_wait() {
                Ok(Some(status)) => {
                    children.remove(&id);
                    return Ok(status.code().unwrap_or(-1));
                }
                Ok(None) => {}
                Err(e) => {
                    children.remove(&id);
                    return Err(format!("wait: {e}"));
                }
            }
        }
        // Poll outside the lock; a game session is minutes-to-hours long, so a
        // 250ms exit-detection latency is invisible.
        tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(250)))
            .await
            .map_err(|e| format!("join wait: {e}"))?;
    }
}

/// Force-stop a running game (`LaunchHandle.kill`). The pending `launch_wait`
/// observes the exit and reaps the child; unknown ids are a no-op (the game
/// already exited).
#[tauri::command]
pub fn launch_kill(state: tauri::State<'_, LaunchState>, id: u64) -> Result<(), String> {
    let mut children = state
        .children
        .lock()
        .map_err(|_| "launch state poisoned".to_string())?;
    if let Some(child) = children.get_mut(&id) {
        child.kill().map_err(|e| format!("kill: {e}"))?;
    }
    Ok(())
}

/// The captured output so far (bounded to the last `LOG_TAIL_LINES` lines).
/// Survives process exit, so the crash screen can show what happened.
#[tauri::command]
pub fn launch_log_tail(
    state: tauri::State<'_, LaunchState>,
    id: u64,
) -> Result<Vec<String>, String> {
    let logs = state
        .logs
        .lock()
        .map_err(|_| "launch state poisoned".to_string())?;
    Ok(logs
        .get(&id)
        .and_then(|tail| tail.lock().ok().map(|buf| buf.iter().cloned().collect()))
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_args_orders_jvm_main_game_without_classpath() {
        let spec = LaunchSpecDto {
            java_path: "java".into(),
            main_class: "net.example.Main".into(),
            jvm_args: vec!["-Xmx2G".into(), "-cp".into(), "a:b".into()],
            game_args: vec!["--username".into(), "Steve".into()],
            game_dir: ".".into(),
        };
        assert_eq!(
            build_args(&spec),
            vec![
                "-Xmx2G",
                "-cp",
                "a:b",
                "net.example.Main",
                "--username",
                "Steve"
            ]
        );
    }

    #[test]
    fn push_tail_caps_at_limit_dropping_oldest() {
        let tail = Mutex::new(VecDeque::new());
        for i in 0..(LOG_TAIL_LINES + 5) {
            push_tail(&tail, &format!("line {i}"));
        }
        let buf = tail.lock().unwrap();
        assert_eq!(buf.len(), LOG_TAIL_LINES);
        assert_eq!(buf.front().map(String::as_str), Some("line 5"));
    }

    #[cfg(unix)]
    #[test]
    fn spawn_process_runs_captures_output_and_exits() {
        // Use the shell as the "jvm": -c <script> ignores the trailing main/game
        // args, prints to both streams, exits 7. Proves spawn + piped capture +
        // wait wiring without a real JRE.
        let spec = LaunchSpecDto {
            java_path: "/bin/sh".into(),
            main_class: String::new(),
            jvm_args: vec!["-c".into(), "echo out; echo err >&2; exit 7".into()],
            game_args: vec![],
            game_dir: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let mut child = spawn_process(&spec).expect("spawn");
        let mut out = String::new();
        let mut err = String::new();
        use std::io::Read;
        child
            .stdout
            .take()
            .unwrap()
            .read_to_string(&mut out)
            .unwrap();
        child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut err)
            .unwrap();
        let status = child.wait().expect("wait");
        assert_eq!(status.code(), Some(7));
        assert_eq!(out.trim(), "out");
        assert_eq!(err.trim(), "err");
    }
}

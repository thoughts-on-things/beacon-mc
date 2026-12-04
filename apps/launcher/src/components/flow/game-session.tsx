import { useEffect, useRef, useState } from "react";

import { BeaconMark } from "@thoughts-on-things/beacon-ui";
import type { LaunchHandle } from "@beacon/launch";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import {
  appendLogLines,
  describeExit,
  logLineLevel,
  type LaunchLogEvent,
} from "../../lib/game-logs";
import { Icon } from "../icons";
import { FlowShell } from "./flow-shell";

/**
 * Game session — the screen that owns a spawned JVM.
 *
 * Once `runLaunch` hands back the process handle, this view tracks the whole
 * session the way Modrinth's instance page does: a live status chip, a log
 * console streaming the JVM's stdout/stderr (`launch-log` events, seeded from
 * the native tail so late subscribers still see boot lines), a Stop button,
 * and honest end-states — a clean close goes quiet, a non-zero exit becomes a
 * crash screen with the logs already open and copyable. That last part is the
 * point: a modded client that dies in its first seconds (a loader boot
 * failure, a broken mod) used to look like "the game just closed".
 */
export function GameSession({
  serverName,
  autoJoins,
  handle,
  onBack,
  onRelaunch,
}: {
  serverName: string | null;
  autoJoins: boolean;
  handle: LaunchHandle;
  onBack: () => void;
  onRelaunch: () => void;
}) {
  const [exit, setExit] = useState<{ code: number } | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [copied, setCopied] = useState(false);
  // Set when the user clicks Stop: the kill reports a signal/non-zero exit,
  // which must read as "stopped", not as a crash.
  const [stopRequested, setStopRequested] = useState(false);

  const launchId = handle.id;

  // Live log stream: seed from the native tail (lines emitted before this
  // view mounted), then follow `launch-log` events for this launch id,
  // coalescing bursts into one render per frame.
  useEffect(() => {
    if (launchId === undefined) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let pending: string[] = [];
    let raf = 0;
    const flush = () => {
      raf = 0;
      if (disposed || pending.length === 0) return;
      const batch = pending;
      pending = [];
      setLines((prev) => appendLogLines(prev, batch));
    };
    (async () => {
      const tail = await invoke<string[]>("launch_log_tail", { id: launchId }).catch(
        () => [] as string[],
      );
      if (disposed) return;
      setLines((prev) => appendLogLines(tail, prev));
      unlisten = await listen<LaunchLogEvent>("launch-log", (event) => {
        if (event.payload.id !== launchId) return;
        pending.push(event.payload.line);
        if (!raf) raf = requestAnimationFrame(flush);
      });
      if (disposed) unlisten();
    })();
    return () => {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      unlisten?.();
    };
  }, [launchId]);

  // The session's terminal state comes from the process itself.
  useEffect(() => {
    let disposed = false;
    handle
      .wait()
      .then((code) => {
        if (!disposed) setExit({ code });
      })
      .catch(() => {
        if (!disposed) setExit({ code: -1 });
      });
    return () => {
      disposed = true;
    };
  }, [handle]);

  const exited = exit !== null;
  const crashed = exited && !stopRequested && describeExit(exit.code).crashed;

  // A crash opens the console unprompted — the logs ARE the explanation.
  useEffect(() => {
    if (crashed) setShowLogs(true);
  }, [crashed]);

  const stopGame = () => {
    setStopRequested(true);
    handle.kill?.().catch(() => {});
  };

  const copyLogs = async () => {
    // Copy the full native tail, not just the rendered window.
    const all =
      launchId === undefined
        ? null
        : await invoke<string[]>("launch_log_tail", { id: launchId }).catch(() => null);
    const text = (all && all.length > 0 ? all : lines).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard denied — nothing useful to surface here.
    }
  };

  const eyebrow = crashed ? "Crashed" : exited ? "Session ended" : "Now playing";
  const title = crashed
    ? "Minecraft crashed"
    : exited
      ? stopRequested
        ? "Game stopped"
        : "Minecraft closed"
      : "The game is running";
  const status = crashed
    ? `${describeExit(exit.code).message} The log below shows what happened. Copy it when reporting the problem.`
    : exited
      ? "You can launch again whenever you're ready."
      : autoJoins && serverName
        ? `Minecraft is running in its own window and connects you to ${serverName} automatically.`
        : "Minecraft is running in its own window. You can leave the launcher open.";

  return (
    <FlowShell>
      <div className={`flow-center${showLogs ? " is-wide" : ""}`}>
        <div className={`launch-beacon${crashed ? " is-error" : ""}`}>
          {!exited && <div className="launch-beam" />}
          <BeaconMark size={56} />
        </div>
        <div className="fl-eyebrow">
          <i />
          {eyebrow}
        </div>
        <h1 className="signin-title">{serverName ?? title}</h1>
        <div
          className={`session-chip${crashed ? " is-error" : exited ? " is-idle" : ""}`}
        >
          <i />
          {crashed ? `Exited · code ${exit.code}` : exited ? "Not running" : "Running"}
        </div>
        <div className="launch-status">{status}</div>

        {showLogs ? (
          <LogConsole lines={lines} live={!exited} copied={copied} onCopy={copyLogs} />
        ) : null}

        <div className="cf-actions" style={{ marginTop: 12 }}>
          {crashed ? (
            <button className="btn btn-primary lg" onClick={onRelaunch}>
              <Icon.refresh width={16} height={16} /> Try again
            </button>
          ) : null}
          {!exited ? (
            <button className="btn lg" onClick={stopGame} disabled={stopRequested}>
              <Icon.stop width={15} height={15} />
              {stopRequested ? "Stopping…" : "Stop game"}
            </button>
          ) : null}
          <button className="btn lg" onClick={() => setShowLogs((v) => !v)}>
            <Icon.terminal width={15} height={15} />
            {showLogs ? "Hide logs" : "View logs"}
          </button>
          <button className="btn lg" onClick={onBack}>
            Back to library
          </button>
        </div>
      </div>
    </FlowShell>
  );
}

/** The console: autoscrolls while the session is live, unless the user has
 *  scrolled up to read — then it stays put until they return to the bottom. */
function LogConsole({
  lines,
  live,
  copied,
  onCopy,
}: {
  lines: string[];
  live: boolean;
  copied: boolean;
  onCopy: () => void;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);

  useEffect(() => {
    const body = bodyRef.current;
    if (body && atBottomRef.current) body.scrollTop = body.scrollHeight;
  }, [lines]);

  return (
    <div className="log-console">
      <div className="log-console-head">
        <span className="log-console-title">
          Game log{live ? " · live" : ""}
        </span>
        <button className="btn sm" onClick={onCopy}>
          {copied ? <Icon.check width={13} height={13} /> : <Icon.copy width={13} height={13} />}
          {copied ? "Copied" : "Copy logs"}
        </button>
      </div>
      <div
        ref={bodyRef}
        className="log-console-body"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {lines.length === 0 ? (
          <span className="log-empty">Waiting for game output…</span>
        ) : (
          lines.map((line, i) => (
            <span key={i} className={`log-line is-${logLineLevel(line)}`}>
              {line}
            </span>
          ))
        )}
      </div>
    </div>
  );
}

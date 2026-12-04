import { useEffect, useRef, useState } from "react";

import { BeaconMark } from "@thoughts-on-things/beacon-ui";

import { atlasPageUrl } from "../../lib/atlas";
import {
  isMicrosoftAuthConfigured,
  isUnplayableAccountError,
  resolveIdentity,
  signInWithDeviceCode,
  signOut,
  type DeviceCodePrompt,
  type SignInResult,
} from "../../lib/auth";
import { openExternalUrl } from "../../lib/external";
import { isTauri } from "../../lib/tauri";
import { Icon, MicrosoftLogo } from "../icons";
import { FlowShell } from "./flow-shell";

/**
 * First-run sign-in. The launcher does its own Microsoft login (Beacon/Atlas
 * never see Microsoft credentials) via the device-code flow: no embedded
 * webview, no client secret. We show the user a short code + a verification URL;
 * they authorize in their own browser; we poll until done, then confirm the
 * account can actually play Minecraft before entering the app.
 */
type SignInState =
  | { phase: "idle" }
  | { phase: "starting" }
  | { phase: "awaiting"; prompt: DeviceCodePrompt }
  | { phase: "verifying" }
  | { phase: "error"; message: string };

export function SignInScreen({ onSignIn }: { onSignIn: () => void }) {
  const [state, setState] = useState<SignInState>({ phase: "idle" });
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const configured = isMicrosoftAuthConfigured();

  // Abort an in-flight poll loop if the screen unmounts.
  useEffect(() => () => abortRef.current?.abort(), []);

  const startSignIn = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setCopied(false);
    setState({ phase: "starting" });

    const result = await signInWithDeviceCode((prompt) => {
      if (!controller.signal.aborted) setState({ phase: "awaiting", prompt });
    }, controller.signal);
    if (controller.signal.aborted) return;

    if (!result.ok) {
      if (result.reason === "cancelled") {
        setState({ phase: "idle" });
        return;
      }
      setState({ phase: "error", message: signInErrorMessage(result) });
      return;
    }

    // Authorized. Confirm a usable Minecraft session before letting them in, so
    // "no Java profile" / "child account" surfaces here, not at first launch.
    setState({ phase: "verifying" });
    try {
      const identity = await resolveIdentity();
      if (controller.signal.aborted) return;
      if (!identity) {
        setState({ phase: "error", message: "Sign-in didn't complete. Please try again." });
        return;
      }
      onSignIn();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (isUnplayableAccountError(error)) {
        // This account can never play (no Java profile, child account, …) — sign
        // back out so they aren't stuck "signed in" with an unusable account.
        await signOut();
        setState({
          phase: "error",
          message: error instanceof Error ? error.message : "This account can't play Minecraft.",
        });
        return;
      }
      // Transient (network / service blip): they're authenticated, so let them
      // in — the real issue, if any, surfaces with a retry at launch.
      onSignIn();
    }
  };

  const cancel = () => {
    abortRef.current?.abort();
    setState({ phase: "idle" });
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      // Clipboard blocked — the code is on screen to type by hand.
    }
  };

  // ── The "enter this code" panel, shown while we poll. ──
  if (state.phase === "awaiting") {
    const { prompt } = state;
    return (
      <FlowShell>
        <div className="flow-center">
          <div className="signin-mark">
            <BeaconMark size={40} />
          </div>
          <h1 className="signin-title">Sign in with Microsoft</h1>
          <p className="signin-sub">
            Open the page below and enter this code to finish signing in.
          </p>

          <div className="dc-code">
            <code>{prompt.userCode}</code>
            <button className="btn" onClick={() => void copyCode(prompt.userCode)}>
              {copied ? <Icon.check width={15} height={15} /> : null}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>

          <div className="dc-actions">
            <button className="btn btn-primary lg" onClick={() => void openExternalUrl(prompt.verificationUri)}>
              Open the sign-in page
            </button>
            <div className="dc-url mono">{prompt.verificationUri}</div>
          </div>

          <div className="launch-status" style={{ marginTop: 16 }}>
            <span className="blink">Waiting for you to finish in the browser…</span>
          </div>
          <button className="btn" style={{ marginTop: 14 }} onClick={cancel}>
            Cancel
          </button>
        </div>
      </FlowShell>
    );
  }

  if (state.phase === "verifying" || state.phase === "starting") {
    return (
      <FlowShell>
        <div className="flow-center">
          <div className="signin-mark">
            <BeaconMark size={40} />
          </div>
          <h1 className="signin-title">
            {state.phase === "verifying" ? "Signing you in" : "Connecting to Microsoft"}
          </h1>
          <div className="launch-status">
            <span className="blink">working…</span>
          </div>
        </div>
      </FlowShell>
    );
  }

  // ── Idle / error: the welcome + the call to action. ──
  return (
    <FlowShell>
      <div className="flow-center">
        <div className="signin-mark">
          <BeaconMark size={40} />
        </div>
        <div className="fl-eyebrow">
          <i />
          First run
        </div>
        <h1 className="signin-title">Welcome to Beacon</h1>
        <p className="signin-sub">
          Your worlds, your mods, your loadouts. Synced and ready on any machine.
          Sign in with the Microsoft account that owns your Minecraft.
        </p>

        {state.phase === "error" ? (
          <div className="dc-error">
            <Icon.info width={15} height={15} /> {state.message}
          </div>
        ) : null}

        <button className="ms-btn" onClick={() => void startSignIn()} disabled={!configured}>
          <MicrosoftLogo />
          {state.phase === "error" ? "Try again" : "Sign in with Microsoft"}
        </button>

        {configured ? (
          <div className="signin-foot">
            Beacon never sees your Microsoft password. By continuing you agree to
            the <ExternalLink href={atlasPageUrl("/terms")}>Terms</ExternalLink>{" "}
            &amp;{" "}
            <ExternalLink href={atlasPageUrl("/privacy")}>
              Privacy Policy
            </ExternalLink>
            .
          </div>
        ) : (
          <div className="signin-foot">
            Microsoft sign-in isn’t configured for this build. Set{" "}
            <code>VITE_MICROSOFT_CLIENT_ID</code> to your Azure public-client app id.
          </div>
        )}
      </div>
    </FlowShell>
  );
}

/** A text link that opens in the user's real browser: a native anchor off-Tauri
 *  (the dev preview), routed through the desktop app's `open_external` so it
 *  never navigates the launcher's own webview. */
function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        if (isTauri()) {
          e.preventDefault();
          void openExternalUrl(href);
        }
      }}
    >
      {children}
    </a>
  );
}

function signInErrorMessage(result: Extract<SignInResult, { ok: false }>): string {
  switch (result.reason) {
    case "expired":
      return "The sign-in request timed out. Please try again.";
    case "declined":
      return "Sign-in was cancelled in the browser.";
    default:
      return result.message ?? "Sign-in failed. Please try again.";
  }
}

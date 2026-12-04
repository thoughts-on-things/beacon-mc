import { BeaconMark } from "@thoughts-on-things/beacon-ui";

import { useAccount } from "../lib/auth";
import { Icon } from "./icons";
import { PlayerAvatar } from "./player-avatar";

export type NavKey = "library" | "browse" | "settings";

/**
 * Left navigation rail. The brand lockup is the only persistent Beacon
 * identity in the steady-state chrome; everything else is platform-neutral.
 */
export function Sidebar({
  active,
  onNavigate,
}: {
  active: NavKey;
  onNavigate: (key: NavKey) => void;
}) {
  const account = useAccount();
  const items = [
    { k: "library", label: "Servers", Glyph: Icon.servers },
    { k: "browse", label: "Browse", Glyph: Icon.compass },
  ] as const;

  const username = account?.username ?? "Signed in";

  return (
    <nav className="lw-sidebar">
      <div className="brand">
        <BeaconMark size={24} className="mark" />
        <div>
          <b>Beacon</b>
          <small>Launcher</small>
        </div>
      </div>

      <div className="nav">
        {items.map((it) => (
          <button
            key={it.k}
            className={"navitem" + (active === it.k ? " on" : "")}
            onClick={() => onNavigate(it.k)}
          >
            <it.Glyph />
            <span>{it.label}</span>
          </button>
        ))}
      </div>

      <div className="nav-foot">
        <button
          className={"navitem" + (active === "settings" ? " on" : "")}
          onClick={() => onNavigate("settings")}
        >
          <Icon.settings />
          <span>Settings</span>
        </button>
        <div className="acct">
          <PlayerAvatar username={account?.username} uuid={account?.uuid} />
          <div className="who">
            <b>{username}</b>
            <span>Microsoft account</span>
          </div>
        </div>
      </div>
    </nav>
  );
}

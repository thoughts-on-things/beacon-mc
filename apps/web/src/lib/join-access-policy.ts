import type { McSyncStatus, Status } from "@beacon/shared/db";
import { BEDROCK_PORT, type McEdition } from "@beacon/shared/bedrock-crossplay";

type ServerInfoLike = {
  address: string;
  versionLabel: string;
  host?: string;
  bedrockPort?: number;
};

type ProfileLike = {
  status: Status;
  mcUsername: string | null;
  mcSyncStatus: McSyncStatus;
  /** Absent means Java. */
  mcEdition?: McEdition;
};

export type JoinInstructionField = {
  label: string;
  value: string;
  locked?: boolean;
  copyable?: boolean;
  mono?: boolean;
  dim?: boolean;
  wide?: boolean;
};

export type LauncherInstruction = {
  title: string;
  body: string;
};

export type JoinInstructionsModel = {
  state: "pending" | "ready";
  fields: JoinInstructionField[];
  launcherInstructions: LauncherInstruction[];
};

export function buildJoinInstructionsModel(
  profile: ProfileLike,
  serverInfo: ServerInfoLike,
): JoinInstructionsModel {
  if (profile.status !== "approved") {
    return {
      state: "pending",
      fields: [
        lockedField("Address"),
        lockedField("Version"),
        {
          label: "Allowlist",
          value: "Waiting for admin approval",
          locked: true,
        },
        {
          label: "As",
          value: profile.mcUsername ?? "Not claimed",
          locked: true,
          mono: !!profile.mcUsername,
          dim: !profile.mcUsername,
        },
      ],
      launcherInstructions: [],
    };
  }

  // The reconciler keeps these states honest: "synced" is confirmed on the
  // server, "invalid" asks for a fresh Minecraft sign-in, and "pending"
  // resolves itself within a tick or two with no action needed.
  const allowlistStatus =
    profile.mcSyncStatus === "synced"
      ? "On allowlist"
      : profile.mcSyncStatus === "invalid"
        ? "Minecraft login needs refresh"
        : "On allowlist shortly (syncing)";
  const playerName = profile.mcUsername ?? "your Minecraft player";

  if (profile.mcEdition === "bedrock") {
    // Bedrock players dial Geyser: the bare host plus the Bedrock UDP port,
    // entered as two fields in Bedrock's Add Server form. Geyser speaks the
    // current Bedrock release, so there's no version to match.
    const host = serverInfo.host ?? serverInfo.address.split(":")[0]!;
    const port = String(serverInfo.bedrockPort ?? BEDROCK_PORT);
    return {
      state: "ready",
      fields: [
        { label: "Address", value: host, copyable: true, mono: true, wide: true },
        { label: "Port", value: port, copyable: true, mono: true },
        { label: "Allowlist", value: allowlistStatus },
        {
          label: "As",
          value: playerName,
          mono: !!profile.mcUsername,
          dim: !profile.mcUsername,
        },
      ],
      launcherInstructions: [
        {
          title: "Minecraft",
          body: "Use Minecraft (Bedrock Edition), kept up to date, on a phone, tablet or Windows PC.",
        },
        {
          title: "Servers",
          body: `Open Play, then Servers, then Add Server. Enter ${host} and port ${port}.`,
        },
        {
          title: "Allowlist",
          body: `Sign in with the same Xbox account; you'll join as ${playerName}.`,
        },
      ],
    };
  }

  return {
    state: "ready",
    fields: [
      {
        label: "Address",
        value: serverInfo.address,
        copyable: true,
        mono: true,
        wide: true,
      },
      {
        label: "Version",
        value: serverInfo.versionLabel,
      },
      {
        label: "Allowlist",
        value: allowlistStatus,
      },
      {
        label: "As",
        value: playerName,
        mono: !!profile.mcUsername,
        dim: !profile.mcUsername,
      },
    ],
    launcherInstructions: [
      {
        title: "Launcher",
        body: `Use Minecraft Java Edition ${serverInfo.versionLabel}.`,
      },
      {
        title: "Multiplayer",
        body: `Add ${serverInfo.address} as the server address.`,
      },
      {
        title: "Allowlist",
        body: `Join as ${playerName}; access is tied to your Minecraft login.`,
      },
    ],
  };
}

function lockedField(label: string): JoinInstructionField {
  return {
    label,
    value: "Hidden until approval",
    locked: true,
    dim: true,
    wide: label === "Address",
  };
}

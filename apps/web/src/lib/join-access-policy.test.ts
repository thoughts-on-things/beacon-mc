import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildJoinInstructionsModel } from "./join-access-policy";

const serverInfo = {
  address: "play.example.com:25570",
  versionLabel: "1.21.4",
};

describe("join access policy", () => {
  it("hides server join details from pending users", () => {
    const model = buildJoinInstructionsModel(
      {
        status: "pending",
        mcUsername: "PendingPlayer",
        mcSyncStatus: "pending",
      },
      serverInfo,
    );

    assert.equal(model.state, "pending");
    assert.equal(model.launcherInstructions.length, 0);
    assert.deepEqual(
      model.fields.map((field) => [field.label, field.value, field.copyable]),
      [
        ["Address", "Hidden until approval", undefined],
        ["Version", "Hidden until approval", undefined],
        ["Allowlist", "Waiting for admin approval", undefined],
        ["As", "PendingPlayer", undefined],
      ],
    );
  });

  it("shows approved users copyable address, version, allowlist status, and launcher steps", () => {
    const model = buildJoinInstructionsModel(
      {
        status: "approved",
        mcUsername: "ApprovedPlayer",
        mcSyncStatus: "synced",
      },
      serverInfo,
    );

    assert.equal(model.state, "ready");
    assert.deepEqual(
      model.fields.map((field) => [field.label, field.value, field.copyable]),
      [
        ["Address", "play.example.com:25570", true],
        ["Version", "1.21.4", undefined],
        ["Allowlist", "On allowlist", undefined],
        ["As", "ApprovedPlayer", undefined],
      ],
    );
    assert.deepEqual(model.launcherInstructions, [
      {
        title: "Launcher",
        body: "Use Minecraft Java Edition 1.21.4.",
      },
      {
        title: "Multiplayer",
        body: "Add play.example.com:25570 as the server address.",
      },
      {
        title: "Allowlist",
        body: "Join as ApprovedPlayer; access is tied to your Minecraft login.",
      },
    ]);
  });

  it("shows a reassuring 'syncing' allowlist status while pending sync", () => {
    const model = buildJoinInstructionsModel(
      {
        status: "approved",
        mcUsername: "ApprovedPlayer",
        mcSyncStatus: "pending",
      },
      serverInfo,
    );

    const allowlist = model.fields.find((f) => f.label === "Allowlist");
    assert.equal(allowlist?.value, "On allowlist shortly (syncing)");
  });

  it("surfaces a refresh prompt when Minecraft identity needs repair", () => {
    const model = buildJoinInstructionsModel(
      {
        status: "approved",
        mcUsername: "Nope123",
        mcSyncStatus: "invalid",
      },
      serverInfo,
    );

    const allowlist = model.fields.find((f) => f.label === "Allowlist");
    assert.equal(allowlist?.value, "Minecraft login needs refresh");
  });
  it("gives Bedrock members the host and Bedrock port instead of Java steps", () => {
    const model = buildJoinInstructionsModel(
      {
        status: "approved",
        mcUsername: ".Cool_Gamer",
        mcSyncStatus: "synced",
        mcEdition: "bedrock",
      },
      { ...serverInfo, host: "play.example.com", bedrockPort: 19140 },
    );

    assert.equal(model.state, "ready");
    assert.deepEqual(
      model.fields.map((field) => [field.label, field.value, field.copyable]),
      [
        ["Address", "play.example.com", true],
        ["Port", "19140", true],
        ["Allowlist", "On allowlist", undefined],
        ["As", ".Cool_Gamer", undefined],
      ],
    );
    assert.ok(
      model.launcherInstructions.every((step) => !/Java/.test(step.body)),
    );
  });
});

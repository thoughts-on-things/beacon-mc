import assert from "node:assert/strict";
import test from "node:test";
import { runPanelCommand, stripAnsi } from "./tui-runner.js";

test("stripAnsi removes CSI color and cursor sequences", () => {
  assert.equal(stripAnsi("[32mgreen[39m"), "green");
  assert.equal(stripAnsi("plain text"), "plain text");
  assert.equal(stripAnsi("[2K[1;31mbold red[0m"), "bold red");
});

test("runPanelCommand captures stdout output and the exit code", async () => {
  const capture = await runPanelCommand("test command", async () => {
    console.log("first line");
    console.log("second line");
    return 0;
  });

  assert.equal(capture.code, 0);
  assert.deepEqual(capture.lines, ["first line", "second line"]);
  assert.ok(capture.durationMs >= 0);
});

test("runPanelCommand reports a non-zero exit code and keeps output", async () => {
  const capture = await runPanelCommand("failing command", async () => {
    process.stdout.write("partial output\n");
    return 3;
  });

  assert.equal(capture.code, 3);
  assert.deepEqual(capture.lines, ["partial output"]);
});

test("runPanelCommand turns a thrown error into a failed capture", async () => {
  const capture = await runPanelCommand("throwing command", async () => {
    throw new Error("boom");
  });

  assert.equal(capture.code, 1);
  assert.ok(capture.lines.some((line) => line.includes("boom")));
});

test("runPanelCommand strips ANSI from captured output", async () => {
  const capture = await runPanelCommand("colored command", async () => {
    process.stdout.write("[33mhighlighted[39m\n");
    return 0;
  });

  assert.deepEqual(capture.lines, ["highlighted"]);
});

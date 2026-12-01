import { test } from "node:test";
import assert from "node:assert/strict";
import { releaseWindow } from "./VersionPicker.js";

test("releaseWindow shows the whole list when it fits the terminal", () => {
  assert.deepEqual(releaseWindow(4, 0, 10), { start: 0, end: 4 });
  assert.deepEqual(releaseWindow(4, 3, 10), { start: 0, end: 4 });
});

test("releaseWindow keeps the top fixed until the selection passes the bottom edge", () => {
  // 20 releases, 5 visible. Selecting within the first window keeps start at 0.
  assert.deepEqual(releaseWindow(20, 0, 5), { start: 0, end: 5 });
  assert.deepEqual(releaseWindow(20, 4, 5), { start: 0, end: 5 });
  // Moving past the bottom edge slides the window down by one.
  assert.deepEqual(releaseWindow(20, 5, 5), { start: 1, end: 6 });
  assert.deepEqual(releaseWindow(20, 10, 5), { start: 6, end: 11 });
});

test("releaseWindow clamps to the end of the list so it never overshoots", () => {
  // Selecting the last item pins the window to the tail, full height.
  assert.deepEqual(releaseWindow(20, 19, 5), { start: 15, end: 20 });
});

test("releaseWindow never produces a window taller than the list", () => {
  const { start, end } = releaseWindow(3, 2, 50);
  assert.equal(start, 0);
  assert.equal(end, 3);
});

test("releaseWindow handles an empty list", () => {
  assert.deepEqual(releaseWindow(0, 0, 10), { start: 0, end: 0 });
});

test("releaseWindow keeps the selection inside the returned window", () => {
  // Property check across a long history on a very short terminal.
  const total = 40;
  const visible = 3;
  for (let index = 0; index < total; index++) {
    const { start, end } = releaseWindow(total, index, visible);
    assert.ok(index >= start && index < end, `index ${index} fell outside [${start}, ${end})`);
    assert.ok(end - start <= visible, `window ${end - start} exceeded ${visible}`);
  }
});

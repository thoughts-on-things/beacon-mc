import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { RequestBodyTooLargeError, readLimitedJson } from "./read-limited-json";

describe("readLimitedJson", () => {
  it("parses a JSON stream within the byte limit", async () => {
    const request = new Request("https://example.test", {
      method: "POST",
      body: JSON.stringify({ code: "ok" }),
    });
    assert.deepEqual(await readLimitedJson(request, 64), { code: "ok" });
  });

  it("cancels a chunked stream as soon as it exceeds the limit", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(40));
        controller.enqueue(new Uint8Array(40));
      },
      cancel() {
        cancelled = true;
      },
    });
    const request = new Request("https://example.test", {
      method: "POST",
      body,
      // Required by Node for a streaming request body.
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    await assert.rejects(() => readLimitedJson(request, 64), RequestBodyTooLargeError);
    assert.equal(cancelled, true);
  });
});

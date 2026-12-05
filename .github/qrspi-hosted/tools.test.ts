import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { lstat } from "node:fs/promises";
import { serveTools } from "./tools.ts";

test("long private workspace paths use a short authenticated socket with owned cleanup", async () => {
  const bridge = await serveTools(`/tmp/${"private-workspace-".repeat(20)}/socket`, { call: async call => ({ echoed: call.args }) }, { names: ["fixture"] });
  try {
    assert(Buffer.byteLength(bridge.socket) <= 100);
    assert.equal((await lstat(bridge.socket)).mode & 0o777, 0o600);
    const response = await new Promise<string>((resolve, reject) => {
      const req = request({ socketPath: bridge.socket, path: "/tool", method: "POST", headers: { authorization: `Bearer ${bridge.token}` } }, res => {
        let text = ""; res.on("data", part => text += part); res.on("end", () => resolve(text)); res.on("error", reject);
      });
      req.on("error", reject); req.end(JSON.stringify({ name: "fixture", callId: "read", args: { bounded: true } }));
    });
    assert.deepEqual(JSON.parse(response), { value: { echoed: { bounded: true } } });
  } finally { await bridge.close(); await bridge.close(); }
  await assert.rejects(lstat(bridge.socket), { code: "ENOENT" });
});

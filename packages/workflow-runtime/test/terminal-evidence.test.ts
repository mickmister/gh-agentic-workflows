import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { PrivateStore, digest } from "../src/storage.ts";
import { saveTerminalEvidence } from "../src/terminal-evidence.ts";

test("production PrivateStore retains create-only protection and permits only same-invocation failure corrections", async () => {
  const store = new PrivateStore({ S3_CACHE_BUCKET: "fixture", S3_CACHE_URL: "https://private.invalid", S3_CACHE_ACCESS_KEY_ID: "fixture", S3_CACHE_SECRET_ACCESS_KEY: "fixture" });
  const values = new Map<string, string>();

  store.client.send = (async (command: any) => {
    const key = command.input.Key;

    if (command instanceof PutObjectCommand) { assert.equal(typeof command.input.Body, "string"); values.set(key, command.input.Body as string);

      return {}; }

    assert(command instanceof GetObjectCommand);

    if (!values.has(key)) throw Object.assign(Error("Missing"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });

    const body = values.get(key)!;

    return { Body: Readable.from([Buffer.from(body)]), ETag: digest(body) };
  }) as any;
  const session = { id: "one", executionId: "execution", role: "orchestrator", sourceSha: "a".repeat(40), status: "completed" };
  const provisional = { backend: "spec-kit", session, native: ["retained-private-observation"] };

  await saveTerminalEvidence(store, "archive.json", provisional, "session");
  await assert.rejects(store.put("archive.json", provisional, { create: true }), /preflight conflict/);
  for (const identity of [{ id: "other" }, { executionId: "other" }, { role: "other" }, { sourceSha: "b".repeat(40) }])
    await assert.rejects(saveTerminalEvidence(store, "archive.json", { ...provisional, session: { ...session, ...identity, status: "failed" } }, "session"), /same successful invocation/);
  const failed = { ...provisional, session: { ...session, status: "failed" }, failure: "Late cancellation" };

  await saveTerminalEvidence(store, "archive.json", failed, "session");
  const corrected: any = (await store.read("archive.json"))!.value;

  assert.equal(corrected.session.status, "failed");
  assert.equal(corrected.supersedesTerminalDigest, digest(provisional));
  assert.deepEqual(corrected.native, provisional.native);
  await assert.rejects(saveTerminalEvidence(store, "archive.json", provisional, "session"), /same successful invocation/);
  const engine = { state: { status: "accepted", executionId: "execution", binding: { workspace: "fixture" } } };

  await saveTerminalEvidence(store, "engine.json", engine, "state");
  await saveTerminalEvidence(store, "engine.json", { state: { ...engine.state, status: "uncertain" } }, "state");
  assert.equal(((await store.read("engine.json"))!.value as any).state.status, "uncertain");
});

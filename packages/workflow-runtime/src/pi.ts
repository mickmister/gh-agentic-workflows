import { mkdir, writeFile, readdir, stat, open } from "node:fs/promises";
import { join } from "node:path";
import { assert } from "./validation.ts";
import { limits, boundedText } from "./bounds.ts";
import type { SessionIdentity } from "./session.ts";
import type { EvidenceSink } from "./evidence-sink.ts";
import { NativeCapture } from "./native-capture.ts";

/** Shared Pi configuration and evidence helpers for Spec Kit integrations. */
export async function configurePi(home: string, options: { setEnvironment?: boolean; model?: string } = {}) {
  for (const name of ["INFERENCE_BASE_URL", "INFERENCE_API_KEY"])
    assert(process.env[name], `Missing ${name}`);
  assert(Boolean(process.env.CF_ACCESS_CLIENT_ID) === Boolean(process.env.CF_ACCESS_CLIENT_SECRET), "Cloudflare Access requires both credentials");
  const model = options.model ?? process.env.WORKFLOW_MODEL;
  const dir = join(home, "pi");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (options.setEnvironment !== false) process.env.PI_CODING_AGENT_DIR = dir;
  await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { hosted: {
    baseUrl: process.env.INFERENCE_BASE_URL, api: "openai-completions", apiKey: "${INFERENCE_API_KEY}",
    ...(process.env.CF_ACCESS_CLIENT_ID ? { headers: { "CF-Access-Client-Id": "${CF_ACCESS_CLIENT_ID}", "CF-Access-Client-Secret": "${CF_ACCESS_CLIENT_SECRET}" } } : {}),
    models: model ? [modelDefinition(model)] : [],
  } } }), { mode: 0o600 });
}
export function modelDefinition(id: string) {
  return modelPolicy(id).definition;
}
const warned = new Set<string>();
export function modelPolicy(id: string, configuration = process.env.WORKFLOW_MODEL_METADATA) {
  // oxlint-disable-next-line no-control-regex -- Reject control characters in model identifiers.
  assert(typeof id === "string" && id.trim().length > 0 && id.length <= 200 && !/[\s\x00-\x1f]/.test(id), "Invalid inference model ID");
  let profiles: Record<string, any> = {};
  if (configuration?.trim()) {
    assert(Buffer.byteLength(configuration) <= 64000, "Model metadata configuration exceeds bound");
    profiles = JSON.parse(configuration);
    assert(profiles && typeof profiles === "object" && !Array.isArray(profiles), "Model metadata must be a model-ID map");
  }
  const selected = Object.hasOwn(profiles, id) ? profiles[id] : undefined;
  if (selected !== undefined) {
    assert(selected && typeof selected === "object" && !Array.isArray(selected) &&
      Object.keys(selected).every(key => ["reasoning", "contextWindow", "maxTokens"].includes(key)) &&
      typeof selected.reasoning === "boolean" && Number.isSafeInteger(selected.contextWindow) && selected.contextWindow > 0 &&
      Number.isSafeInteger(selected.maxTokens) && selected.maxTokens > 0 && selected.maxTokens <= selected.contextWindow,
    "Invalid selected-model metadata");
  } else if (!warned.has(id)) {
    warned.add(id);
    console.error("Selected model has no operator metadata profile; using unverified compatibility context/output/reasoning defaults. Set WORKFLOW_MODEL_METADATA to configure actual provider limits.");
  }
  return { source: selected ? "operator-configured" : "compatibility-default-unverified",
    definition: { id, name: id, input: ["text"], ...(selected ?? { reasoning: false, contextWindow: 128000, maxTokens: 12000 }) } };
}
export async function nativeFiles(dir: string, snapshotOnly = false, options: { piEventsStreamed?: boolean } = {}): Promise<Record<string, string>> {
  const output: Record<string, string> = {};
  const streamed = options.piEventsStreamed ? join(dir, "pi-events.log") : undefined;
  let count = 0, bytes = 0;
  async function visit(dir: string, depth = 0) {
    assert(depth <= 8, "Bound exceeded: evidence depth");
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      assert(++count <= limits.files, "Bound exceeded: evidence files");
      const path = join(dir, entry.name);
      // Development's completed observePi collector already persists every stdout
      // event in private execution chunks. Do not embed that duplicate spool in
      // the bounded native-session archive as well. Other files retain all bounds.
      if (entry.isFile() && path === streamed) continue;
      if (entry.isDirectory()) await visit(path, depth + 1);
      else if (entry.isFile() && /\.(jsonl|ndjson|json|log)$/.test(entry.name)) {
        const size = (await stat(path)).size;
        assert(size <= limits.file && (bytes += size) <= limits.evidence, "Bound exceeded: native evidence");
        const handle = await open(path, "r");
        try {
          const buffer = Buffer.alloc(size + (snapshotOnly ? 0 : 1));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
          assert(bytesRead <= size, "Bound exceeded: growing native evidence");
          output[path] = buffer.subarray(0, bytesRead).toString("utf8");
        } finally { await handle.close(); }
      }
    }
  }
  await visit(dir);
  return output;
}
/** Export complete appended native rows while a process is alive, not only on exit. */
export function observeNative(dir: string, evidence?: EvidenceSink, session?: SessionIdentity) {
  let transportFailure: unknown;
  // Continue bounded local parsing after a transport failure. A locally valid
  // answer may be retained separately, but cannot grant successful settlement.
  const capture = new NativeCapture(dir, row => {
    if (!transportFailure) try { evidence?.event("native", evidence.scope(session), row); }
    catch (error) { transportFailure ??= evidence?.failureReason() ?? error; }
  }, async () => {
    if (!transportFailure) try { await evidence?.flush(); }
    catch (error) { transportFailure ??= evidence?.failureReason() ?? error; }
  });
  let chain = Promise.resolve(), failure: unknown;
  const collect = async () => { if (!failure) await capture.collect(); };
  const poll = () => { chain = chain.then(collect).catch(error => { failure ??= error; }); };
  const timer = setInterval(poll, 5000); timer.unref();
  const validateLocal = () => { if (failure) throw failure; capture.assertComplete(); };
  const stop = async () => {
    clearInterval(timer); poll(); await chain; validateLocal();
    if (transportFailure) throw transportFailure;
  };
  const collectNow = async () => { poll(); await chain; validateLocal(); if (transportFailure) throw transportFailure; };
  return Object.assign(stop, { capture, validateLocal, collect: collectNow });
}
export function verifyNative(lines: string[]) {
  const messages = lines.filter(Boolean).map(line => JSON.parse(line))
    .filter(row => row.type === "message" && row.message?.role === "assistant").map(row => row.message);
  assert(messages.length && messages.at(-1).stopReason === "stop", "Native Pi assistant failed or did not finish normally");
  assert(!messages.some(m => m.stopReason === "aborted"), "Native Pi cancellation despite engine settlement");
  // Pi may retry inference within a turn. Preserve errors even after final success.
  return { recoveredAssistantErrors: messages.filter(m => m.stopReason === "error").length };
}
export const finalResponseInstructions = 'Put the final result JSON inside exactly one <final-response>...</final-response> tag pair. Do not put Markdown fences inside the tags. Explanatory prose may appear outside the tags. Inside JSON strings encode literal < as \\u003c so tag-like content cannot be confused with framing. This is a JSON transport envelope, not XML entity encoding.';

/** Legacy readers retain their whole-response JSON contract. Tagged results
 * parse everything after one opening marker through the last closing brace.
 * The closing-tag suffix is ignored, regardless of its spelling or existence.
 * The whole selected slice must be one complete JSON object; no search for a
 * later object or repair of malformed JSON. Callers validate role/identity. */
export function jsonOutput(text: string, requireTag = false): any {
  boundedText(text, limits.text, "JSON output");
  const trimmed = text.trim();
  const opening = "<final-response>", closing = "</final-response>";
  if (!requireTag) try {
    return JSON.parse(trimmed.replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, ""));
  } catch (error) { if (!text.includes(opening) && !text.includes(closing)) throw error; }
  assert(text.split(opening).length === 2 && text.match(/<final-response\b/g)?.length === 1,
    "Final result requires exactly one <final-response> opening marker");
  const start = text.indexOf(opening) + opening.length, end = text.lastIndexOf("}");
  assert(end >= start, "Final response requires a complete JSON object");
  const payload = text.slice(start, end + 1).trim();
  assert(!payload.includes("<"), "Encode literal < inside final response JSON as \\u003c");
  const value = JSON.parse(payload);
  assert(value !== null && typeof value === "object" && !Array.isArray(value), "Final response requires a complete JSON object");
  return value;
}

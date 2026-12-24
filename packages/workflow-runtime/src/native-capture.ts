import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { assert } from "./validation.ts";
import { limits } from "./bounds.ts";
import { createHash, type Hash } from "node:crypto";
import { relative } from "node:path";

type Oversized = { bytes: number; retained: number; parts: number; hash: Hash };
type Cursor = { offset: number; start: number; pending: Buffer; oversized?: Oversized };
export type CaptureOptions = {
  rowBytes?: number | null; // null: no row rejection (neutral invocation transcripts only)
  retainBytes?: number;
  diagnostic?: (value: unknown) => void;
};

/** Byte cursors and bounded row/tail memory; complete rows go to private evidence. */
export class NativeCapture {
  private files = new Map<string, Cursor>();
  private tail: string[] = [];
  private bytes = 0;
  private headers = new Map<string, string>();
  lastAssistant?: any;
  aborted = false;
  recoveredAssistantErrors = 0;
  rows = 0;
  truncated = false;
  private dir: string;
  private emit: (row: unknown, path: string) => void;
  private flush: () => Promise<void>;
  private pattern: RegExp;
  private options: CaptureOptions;
  private maximum: number;
  private violations = 0;
  private maximumRowBytes = 0;
  private maximumRow?: { source: string; byteOffset: number; bytes: number; type?: string };
  private maximumByType: Record<string, number> = Object.create(null);
  private nearLimit = { at75Percent: 0, at90Percent: 0 };
  constructor(dir: string, emit: (row: unknown, path: string) => void = () => {}, flush: () => Promise<void> = async () => {}, pattern = /\.(jsonl|ndjson)$/, options: CaptureOptions = {}) {
    this.dir = dir; this.emit = emit; this.flush = flush; this.pattern = pattern;
    assert(options.rowBytes === null || Number.isSafeInteger(options.rowBytes ?? limits.file) && (options.rowBytes ?? limits.file) > 0 && (options.rowBytes ?? limits.file) <= 3_000_000, "Invalid native row allowance");
    assert(Number.isSafeInteger(options.retainBytes ?? 8_000_000) && (options.retainBytes ?? 8_000_000) >= 0 && (options.retainBytes ?? 8_000_000) <= 8_000_000, "Invalid diagnostic retention allowance");
    this.options = options; this.maximum = options.rowBytes === null ? Infinity : options.rowBytes ?? limits.file;
  }
  snapshot() { return [...this.headers.values(), ...this.tail]; }
  metrics() { return { rowLimitBytes: Number.isFinite(this.maximum) ? this.maximum : null, rowLimitUnlimited: !Number.isFinite(this.maximum), maximumRowBytes: this.maximumRowBytes, maximumRow: this.maximumRow,
    maximumByType: { ...this.maximumByType }, rows: this.rows, violations: this.violations, nearLimit: { ...this.nearLimit } }; }
  private retain(cursor: Cursor, path: string, data: Buffer) {
    const row = cursor.oversized!;

    row.bytes += data.length; row.hash.update(data);
    const retained = data.subarray(0, Math.max(0, (this.options.retainBytes ?? 8_000_000) - row.retained));

    for (let offset = 0; offset < retained.length; offset += 64000) {
      const part = retained.subarray(offset, offset + 64000);

      this.options.diagnostic!({ type: "oversized_row_part", source: relative(this.dir, path), byteOffset: cursor.start,
        index: row.parts++, offset: row.retained, encoding: "base64", data: part.toString("base64") });
      row.retained += part.length;
    }
  }
  private async append(cursor: Cursor, path: string, data: Buffer, complete: boolean) {
    if (!cursor.oversized && cursor.pending.length + data.length > this.maximum) {
      assert(this.options.diagnostic, `Bound exceeded: native row (limit=${this.maximum}, observedAtLeast=${cursor.pending.length + data.length})`);
      cursor.oversized = { bytes: 0, retained: 0, parts: 0, hash: createHash("sha256") };
      this.retain(cursor, path, cursor.pending); cursor.pending = Buffer.alloc(0);
      await this.flush();
    }

    if (cursor.oversized) {
      this.retain(cursor, path, data);
      await this.flush();

      if (complete) this.finishOversized(cursor, path, true);

      return;
    }

    cursor.pending = Buffer.concat([cursor.pending, data]);

    if (!complete) return;

    const line = cursor.pending.toString("utf8"), bytes = cursor.pending.length;

    cursor.pending = Buffer.alloc(0);

    if (!line) return;

    const row = JSON.parse(line);

    this.rows++;

    if (bytes > this.maximumRowBytes) {
      this.maximumRowBytes = bytes;
      this.maximumRow = { source: relative(this.dir, path), byteOffset: cursor.start, bytes, type: typeof row.type === "string" ? row.type.slice(0, 80) : undefined };
    }

    // Bound metric cardinality; event names are untrusted producer data.
    const type = typeof row.type === "string" && row.type.length <= 80 &&
      (Object.hasOwn(this.maximumByType, row.type) || Object.keys(this.maximumByType).length < 63) ? row.type : "other";

    this.maximumByType[type] = Math.max(this.maximumByType[type] ?? 0, bytes);

    if (bytes >= this.maximum * .75) this.nearLimit.at75Percent++;

    if (bytes >= this.maximum * .9) this.nearLimit.at90Percent++;

    if (bytes >= this.maximum * .75) this.options.diagnostic?.({ type: "capture_threshold",
      source: relative(this.dir, path), byteOffset: cursor.start, bytes, rowLimitBytes: this.maximum, eventType: type });

    if (row.type === "session") {
      assert(bytes <= 16000, "Bound exceeded: native session header"); this.headers.set(path, line);
    }

    if (row.type === "message" && row.message?.role === "assistant") {
      this.lastAssistant = row.message; this.aborted ||= row.message.stopReason === "aborted";

      if (row.message.stopReason === "error") this.recoveredAssistantErrors++;
    }

    this.emit(row, path); this.tail.push(line); this.bytes += bytes;

    while (this.bytes > limits.evidence || this.tail.length > limits.events) {
      this.bytes -= Buffer.byteLength(this.tail.shift()!); this.truncated = true;
    }
  }
  private finishOversized(cursor: Cursor, path: string, newline: boolean) {
    const row = cursor.oversized!;

    this.violations++;

    if (row.bytes > this.maximumRowBytes) {
      this.maximumRowBytes = row.bytes; this.maximumRow = { source: relative(this.dir, path), byteOffset: cursor.start, bytes: row.bytes };
    }

    this.options.diagnostic!({ type: "oversized_row", source: relative(this.dir, path), byteOffset: cursor.start,
      bytes: row.bytes, rowLimitBytes: this.maximum, retainedBytes: row.retained, parts: row.parts,
      sha256: row.hash.digest("hex"), complete: newline && row.retained === row.bytes, newline });
    cursor.oversized = undefined;
  }
  async finish() {
    for (const [path, cursor] of this.files) if (cursor.oversized) this.finishOversized(cursor, path, false);
    await this.flush(); this.assertComplete();
  }
  async collect() {
    const visit = async (dir: string, depth = 0): Promise<void> => {
      assert(depth <= 8, "Bound exceeded: evidence depth");

      for (const entry of await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];

        throw error;
      })) {
        const path = join(dir, entry.name);

        if (entry.isDirectory()) { await visit(path, depth + 1); continue; }

        if (!entry.isFile() || !this.pattern.test(entry.name)) continue;

        let cursor = this.files.get(path);

        if (!cursor) {
          assert(this.files.size < limits.files, "Bound exceeded: evidence files");
          this.files.set(path, cursor = { offset: 0, start: 0, pending: Buffer.alloc(0) });
        }

        const end = (await stat(path)).size;

        assert(end >= cursor.offset, "Native evidence was rewritten");
        const file = await open(path, "r");

        try {
          while (cursor.offset < end) {
            const buffer = Buffer.alloc(Math.min(64000, end - cursor.offset));
            const { bytesRead } = await file.read(buffer, 0, buffer.length, cursor.offset);

            assert(bytesRead > 0, "Native evidence was rewritten");
            const data = buffer.subarray(0, bytesRead);
            let from = 0, newline: number;

            while ((newline = data.indexOf(10, from)) >= 0) {
              await this.append(cursor, path, data.subarray(from, newline), true);
              from = newline + 1; cursor.start = cursor.offset + from;
            }

            await this.append(cursor, path, data.subarray(from), false);
            cursor.offset += bytesRead;
            await this.flush(); // Backpressure: do not queue the whole native file in memory.
          }
        } finally { await file.close(); }
      }
    };

    await visit(this.dir);
  }
  assertComplete() {
    assert(this.violations === 0, `Bound exceeded: native row (${this.violations} oversized rows; inspect private diagnostics)`);
    assert([...this.files.values()].every(c => !c.pending.length && !c.oversized), "Incomplete native evidence row");
  }
}

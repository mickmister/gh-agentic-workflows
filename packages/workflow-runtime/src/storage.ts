import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import { assert } from "./validation.ts";
import { missingObject } from "./diagnostics.ts";

export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
// A local preflight conflict, not an AWS status or an atomic-write guarantee.
export class PrivateStoreConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrivateStoreConflict";
  }
}
export class PrivateStore {
  client: S3Client;
  bucket: string;
  prefix: string;
  constructor(env = process.env) {
    this.bucket = env.S3_CACHE_BUCKET!;
    this.prefix =
      (env.S3_CACHE_PREFIX ?? "qrspi").replace(/^\/+|\/+$/g, "") +
      "/qrspi-hosted/";
    assert(
      this.bucket &&
        env.S3_CACHE_URL &&
        env.S3_CACHE_ACCESS_KEY_ID &&
        env.S3_CACHE_SECRET_ACCESS_KEY,
      "Missing private S3 configuration",
    );
    this.client = new S3Client({
      endpoint: env.S3_CACHE_URL,
      region: env.S3_CACHE_REGION ?? "us-east-1",
      forcePathStyle: env.S3_CACHE_PATH_STYLE === "true",
      // Match project-cache provider compatibility: omit optional streaming
      // checksums; exact post-write readback is still required.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: {
        accessKeyId: env.S3_CACHE_ACCESS_KEY_ID,
        secretAccessKey: env.S3_CACHE_SECRET_ACCESS_KEY,
      },
    });
  }
  async read(key: string, signal?: AbortSignal) {
    signal?.throwIfAborted();

    try {
      const r = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: this.prefix + key }),
        { abortSignal: signal },
      );
      const chunks: Buffer[] = [];
      let size = 0;

      const abortBody = () => { (r.Body as any)?.destroy?.(signal?.reason instanceof Error ? signal.reason : new Error("Private read canceled")); };

      signal?.addEventListener("abort", abortBody, { once: true });

      try {
        if (signal?.aborted) abortBody();

        signal?.throwIfAborted();

        for await (const chunk of r.Body as AsyncIterable<Uint8Array>) {
          signal?.throwIfAborted();
          size += chunk.byteLength;
          assert(size <= 32_000_000, "Bound exceeded: private S3 object");
          chunks.push(Buffer.from(chunk));
        }
      } finally { signal?.removeEventListener("abort", abortBody); }

      return {
        value: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        etag: r.ETag!,
      };
    } catch (e: any) {
      signal?.throwIfAborted();

      if (missingObject(e)) return undefined;

      throw e;
    }
  }
  async put(
    key: string,
    value: unknown,
    condition?: { etag: string } | { create: true },
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const body = JSON.stringify(value);

    assert(Buffer.byteLength(body) <= 32_000_000, "Bound exceeded: private S3 publication");

    // Best-effort check-before-create/update, NOT atomic CAS. Overlapping
    // readers can both pass this preflight before either ordinary PUT lands.
    if (condition) {
      const current = await this.read(key, signal);
      const conflict = "create" in condition
        ? current !== undefined
        : !current || !current.etag || current.etag !== condition.etag;

      if (conflict) {
        throw new PrivateStoreConflict("Private S3 preflight conflict");
      }
    }

    signal?.throwIfAborted();

    try { await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.prefix + key,
        Body: body,
        ContentType: "application/json",
      }), { abortSignal: signal },
    ); } catch (error) { signal?.throwIfAborted();

      throw error; }

    const actual = await this.read(key, signal);

    assert(
      actual && digest(actual.value) === digest(value),
      "Private S3 readback failed",
    );

    return actual;
  }
  async admit(key: string, value: unknown) {
    // Any prior record (even unsettled/unknown) forbids another prompt. No time-based lease stealing.
    try {
      await this.put(key, value, { create: true });

      return true;
    } catch (e: any) {
      if (e instanceof PrivateStoreConflict) return false;

      throw e;
    }
  }
}

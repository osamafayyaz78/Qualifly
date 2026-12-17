import { AppError } from "@qualifly/core";
import { AwsClient } from "aws4fetch";

/** File storage for raw job-board snapshots (R2). Keys: raw/{ats}/{board}/{YYYY-MM-DD}/{kind}.json.gz */
export interface BlobStore {
  put(key: string, body: Uint8Array | string, opts?: { contentType?: string; gzip?: boolean }): Promise<void>;
  /** Returns null when the key does not exist. Transparently gunzips gzip-encoded objects. */
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

/** The subset of Cloudflare's R2Bucket binding we use, so this package needs no Workers types. */
export interface R2BucketLike {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string; contentEncoding?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<{
    arrayBuffer(): Promise<ArrayBuffer>;
    httpMetadata?: { contentEncoding?: string };
  } | null>;
  delete(key: string): Promise<void>;
  head(key: string): Promise<unknown>;
}

export async function gzip(data: Uint8Array): Promise<Uint8Array> {
  return pipe(data, new CompressionStream("gzip"));
}

export async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  return pipe(data, new DecompressionStream("gzip"));
}

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([data as BlobPart]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/** Spec 00 §8: storage failures surface as UPSTREAM_FAILED (502), whatever the underlying error was. */
async function upstream<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AppError) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    throw new AppError("UPSTREAM_FAILED", `R2 ${what} failed: ${reason}`, 502);
  }
}

const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
const toBytes = (body: Uint8Array | string) =>
  typeof body === "string" ? new TextEncoder().encode(body) : body;

/** Workers: uses the R2 binding (RAW_SNAPSHOTS). */
export function createR2BindingBlobStore(bucket: R2BucketLike): BlobStore {
  return {
    async put(key, body, opts = {}) {
      const bytes = opts.gzip ? await gzip(toBytes(body)) : toBytes(body);
      await upstream("put", () =>
        bucket.put(key, bytes, {
          httpMetadata: {
            contentType: opts.contentType ?? "application/json",
            ...(opts.gzip ? { contentEncoding: "gzip" } : {}),
          },
        }),
      );
    },
    async get(key) {
      const bytes = await upstream("get", async () => {
        const obj = await bucket.get(key);
        return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
      });
      if (!bytes) return null;
      return isGzip(bytes) ? gunzip(bytes) : bytes;
    },
    async delete(key) {
      await upstream("delete", () => bucket.delete(key));
    },
  };
}

/** Node jobs: R2's S3-compatible API with an access key (R2_* secrets). */
export function createS3BlobStore(opts: {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  fetchImpl?: typeof fetch;
}): BlobStore {
  const client = new AwsClient({
    accessKeyId: opts.accessKeyId,
    secretAccessKey: opts.secretAccessKey,
    service: "s3",
    region: "auto",
  });
  const base = `https://${opts.accountId}.r2.cloudflarestorage.com/${opts.bucket}`;
  const url = (key: string) => `${base}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const doFetch = opts.fetchImpl ?? fetch;

  // Network errors (fetch throws) become UPSTREAM_FAILED too; status errors are checked by each operation.
  const send = (what: string, key: string, init: RequestInit): Promise<Response> =>
    upstream(what, async () => doFetch(await client.sign(url(key), init)));

  return {
    async put(key, body, o = {}) {
      const bytes = o.gzip ? await gzip(toBytes(body)) : toBytes(body);
      const headers: Record<string, string> = { "content-type": o.contentType ?? "application/json" };
      if (o.gzip) headers["content-encoding"] = "gzip";
      const res = await send("put", key, { method: "PUT", body: bytes as BodyInit, headers });
      if (!res.ok) throw new AppError("UPSTREAM_FAILED", `R2 put failed (${res.status})`, 502);
    },
    async get(key) {
      const res = await send("get", key, { method: "GET" });
      if (res.status === 404) return null;
      if (!res.ok) throw new AppError("UPSTREAM_FAILED", `R2 get failed (${res.status})`, 502);
      const bytes = await upstream("get", async () => new Uint8Array(await res.arrayBuffer()));
      return isGzip(bytes) ? gunzip(bytes) : bytes;
    },
    async delete(key) {
      const res = await send("delete", key, { method: "DELETE" });
      if (!res.ok && res.status !== 404)
        throw new AppError("UPSTREAM_FAILED", `R2 delete failed (${res.status})`, 502);
    },
  };
}

/** In-memory store for tests. */
export function createFakeBlobStore(): BlobStore & { keys(): string[] } {
  const data = new Map<string, Uint8Array>();
  return {
    async put(key, body, opts = {}) {
      data.set(key, opts.gzip ? await gzip(toBytes(body)) : toBytes(body));
    },
    async get(key) {
      const b = data.get(key);
      if (!b) return null;
      return isGzip(b) ? gunzip(b) : b;
    },
    async delete(key) {
      data.delete(key);
    },
    keys: () => [...data.keys()],
  };
}

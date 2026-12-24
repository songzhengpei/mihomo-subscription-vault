import type { Env } from "../src/types.ts";

export class MemoryBucket {
  readonly values = new Map<string, Uint8Array>();
  private readonly etags = new Map<string, string>();
  private readonly checksummed = new Set<string>();
  private sequence = 0;

  get bucket(): R2Bucket {
    return this as unknown as R2Bucket;
  }

  async head(key: string) {
    const bytes = this.values.get(key);
    if (!bytes) return null;
    return {
      key,
      etag: this.etags.get(key)!,
      size: bytes.byteLength,
      checksums: this.checksummed.has(key)
        ? { sha256: await crypto.subtle.digest("SHA-256", bytes) }
        : {},
    };
  }

  async get(key: string) {
    const bytes = this.values.get(key)?.slice();
    const object = await this.head(key);
    if (!object || !bytes) return null;
    return {
      ...object,
      text: async () => new TextDecoder().decode(bytes),
      json: async () => JSON.parse(new TextDecoder().decode(bytes)),
      arrayBuffer: async () => bytes.buffer,
    };
  }

  async put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream,
    options?: R2PutOptions,
  ) {
    const bytes = new Uint8Array(
      await new Response(value as BodyInit).arrayBuffer(),
    );
    const condition = options?.onlyIf as R2Conditional | undefined;
    const current = this.etags.get(key);
    if (
      (condition?.etagDoesNotMatch === "*" && current !== undefined) ||
      (condition?.etagMatches !== undefined &&
        condition.etagMatches !== current)
    )
      return null;
    this.values.set(key, bytes);
    const etag = "etag-" + ++this.sequence;
    this.etags.set(key, etag);
    if (options?.sha256) this.checksummed.add(key);
    else this.checksummed.delete(key);
    return { key, etag, size: bytes.length };
  }

  async delete(key: string | string[]) {
    for (const k of typeof key === "string" ? [key] : key) {
      this.values.delete(k);
      this.etags.delete(k);
      this.checksummed.delete(k);
    }
  }

  async list({ prefix = "", delimiter }: R2ListOptions = {}) {
    const objects = [];
    const prefixes = new Set<string>();
    for (const key of this.values.keys()) {
      if (!key.startsWith(prefix)) continue;
      const split = delimiter ? key.indexOf(delimiter, prefix.length) : -1;
      if (split >= 0) prefixes.add(key.slice(0, split + 1));
      else objects.push({ key });
    }
    return { objects, delimitedPrefixes: [...prefixes], truncated: false };
  }
}

export function fixture() {
  const store = new MemoryBucket();
  const env: Env = {
    SUBSCRIPTION_BUCKET: store.bucket,
    ADMIN_TOKEN: "admin-token",
    DOWNLOAD_TOKEN: "download-token",
    PUBLIC_BASE_URL: "https://vault.example",
  };
  return { store, env };
}

import type { CredentialEnvelope } from "../types.ts";

// Domain strings are versioned per feature. They are supplied by the caller,
// never selected from the stored envelope. An unavailable HKDF must fail closed.
const MIN_INSTANCE_SECRET_BYTES = 32;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export function isValidInstanceSecret(value: unknown): value is string {
  return (
    typeof value === "string" &&
    new TextEncoder().encode(value).length >= MIN_INSTANCE_SECRET_BYTES
  );
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function decodeBase64Url(value: string): Uint8Array | null {
  if (value.length === 0 || !BASE64URL_RE.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  try {
    const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function importAesKey(material: Uint8Array): Promise<CryptoKey> {
  if (material.length !== 32) throw new Error("派生密钥长度无效");
  return crypto.subtle.importKey("raw", material, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function deriveDomainKeyMaterial(
  instanceSecret: string,
  domain: string,
): Promise<Uint8Array> {
  const ikm = new TextEncoder().encode(instanceSecret);
  const info = new TextEncoder().encode(domain);
  const hkdfKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: info, info },
    hkdfKey,
    256,
  );
  return new Uint8Array(bits);
}

export async function deriveDomainEncryptionKey(
  instanceSecret: string,
  domain: string,
): Promise<CryptoKey> {
  return importAesKey(await deriveDomainKeyMaterial(instanceSecret, domain));
}

export function isCredentialEnvelope(
  value: unknown,
  domain: string,
): value is CredentialEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const envelope = value as Record<string, unknown>;
  return (
    envelope.schemaVersion === 1 &&
    envelope.algorithm === "AES-GCM" &&
    envelope.kdf === "HKDF-SHA256" &&
    envelope.info === domain &&
    typeof envelope.iv === "string" &&
    typeof envelope.ciphertext === "string"
  );
}

export async function encryptCredential(
  plaintext: object,
  domain: string,
  instanceSecret: string,
): Promise<CredentialEnvelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveDomainEncryptionKey(instanceSecret, domain);
  const encoded = new TextEncoder().encode(JSON.stringify(plaintext));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoded,
  );
  return {
    schemaVersion: 1,
    algorithm: "AES-GCM",
    kdf: "HKDF-SHA256",
    info: domain,
    iv: encodeBase64Url(iv),
    ciphertext: encodeBase64Url(new Uint8Array(ciphertext)),
  };
}

/** Throws when the envelope is malformed, truncated, or sealed with another key. */
export async function decryptCredential(
  envelope: unknown,
  domain: string,
  instanceSecret: string,
): Promise<unknown> {
  if (!isCredentialEnvelope(envelope, domain))
    throw new Error("密文信封格式无效");
  const iv = decodeBase64Url(envelope.iv);
  const ciphertext = decodeBase64Url(envelope.ciphertext);
  if (!iv || iv.length !== 12 || !ciphertext)
    throw new Error("密文信封格式无效");
  const key = await deriveDomainEncryptionKey(instanceSecret, domain);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    key,
    ciphertext,
  );
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      plaintext,
    ),
  );
}

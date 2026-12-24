import type { LlmSecretEnvelope, LlmSecretPlaintext } from "../types.ts";
import {
  decryptCredential,
  deriveDomainEncryptionKey,
  deriveDomainKeyMaterial,
  encryptCredential,
  isCredentialEnvelope,
} from "./credential-crypto.ts";
export {
  decodeBase64Url,
  encodeBase64Url,
  isValidInstanceSecret,
} from "./credential-crypto.ts";

const LLM_KDF_INFO = "msv/llm-credential/v1";
const MAX_API_KEY_LENGTH = 512;

export async function sha256HexBytes(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function sha256HexText(text: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(text));
}

/**
 * Exported separately so tests can pin the derivation against a known vector.
 */
export function deriveLlmKeyMaterial(
  instanceSecret: string,
): Promise<Uint8Array> {
  return deriveDomainKeyMaterial(instanceSecret, LLM_KDF_INFO);
}

export function deriveLlmEncryptionKey(
  instanceSecret: string,
): Promise<CryptoKey> {
  return deriveDomainEncryptionKey(instanceSecret, LLM_KDF_INFO);
}

export function isLlmSecretEnvelope(
  value: unknown,
): value is LlmSecretEnvelope {
  return isCredentialEnvelope(value, LLM_KDF_INFO);
}

export function isLlmSecretPlaintext(
  value: unknown,
): value is LlmSecretPlaintext {
  if (typeof value !== "object" || value === null) return false;
  const plaintext = value as Record<string, unknown>;
  const extra = plaintext.extra;
  return (
    typeof plaintext.apiKey === "string" &&
    plaintext.apiKey.length > 0 &&
    plaintext.apiKey.length <= MAX_API_KEY_LENGTH &&
    (extra === undefined ||
      (typeof extra === "object" && extra !== null && !Array.isArray(extra)))
  );
}

export function encryptLlmSecret(
  plaintext: LlmSecretPlaintext,
  instanceSecret: string,
): Promise<LlmSecretEnvelope> {
  return encryptCredential(plaintext, LLM_KDF_INFO, instanceSecret);
}

export async function decryptLlmSecret(
  envelope: unknown,
  instanceSecret: string,
): Promise<LlmSecretPlaintext> {
  const value = await decryptCredential(envelope, LLM_KDF_INFO, instanceSecret);
  if (!isLlmSecretPlaintext(value)) throw new Error("密文内容无效");
  return {
    apiKey: value.apiKey,
    extra: value.extra ?? {},
  };
}

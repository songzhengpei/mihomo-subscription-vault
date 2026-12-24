import { encodeBase64Url, decodeBase64Url } from "./credential-crypto.ts";
import { timingSafeEqual } from "node:crypto";

const ITERATIONS = 100_000;
const PASSWORD_HASH_PATTERN =
  /^pbkdf2-sha256\$(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;

async function derivePassword(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export async function createPasswordHash(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await derivePassword(password, salt, ITERATIONS);
  return `pbkdf2-sha256$${ITERATIONS}$${encodeBase64Url(salt)}$${encodeBase64Url(derived)}`;
}

export function isPasswordHash(value: string): boolean {
  return PASSWORD_HASH_PATTERN.test(value);
}

export async function verifyPassword(
  password: string,
  encodedHash: string,
): Promise<boolean> {
  const match = PASSWORD_HASH_PATTERN.exec(encodedHash);
  if (!match) return false;
  const iterations = Number(match[1]);
  const salt = decodeBase64Url(match[2]!);
  const expected = decodeBase64Url(match[3]!);
  if (
    !Number.isSafeInteger(iterations) ||
    iterations < 100_000 ||
    iterations > 1_000_000 ||
    !salt ||
    salt.length < 16 ||
    !expected ||
    expected.length !== 32
  ) {
    return false;
  }
  const actual = await derivePassword(password, salt, iterations);
  return timingSafeEqual(actual, expected);
}

import {
  createHash,
  timingSafeEqual as nodeTimingSafeEqual,
} from "node:crypto";

export function timingSafeEqual(a: string, b: string): boolean {
  // Keep synchronous callers (including provider projection) on fixed-width digests.
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  // Workers extends SubtleCrypto. Node provides the same primitive in node:crypto.
  return typeof crypto.subtle.timingSafeEqual === "function"
    ? crypto.subtle.timingSafeEqual(left, right)
    : nodeTimingSafeEqual(left, right);
}

export function verifyToken(provided: string, expected: string): boolean {
  return timingSafeEqual(provided, expected);
}

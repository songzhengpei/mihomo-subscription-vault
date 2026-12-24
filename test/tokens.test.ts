import { describe, it, expect, vi } from "vitest";
import { timingSafeEqual as compare } from "node:crypto";
import { timingSafeEqual, verifyToken } from "../src/security/tokens.ts";

describe("tokens", () => {
  describe("timingSafeEqual", () => {
    it("uses the Workers comparator with two full SHA-256 digests even for unequal lengths", () => {
      const equal = vi.fn((a: Uint8Array, b: Uint8Array) => compare(a, b));
      vi.stubGlobal("crypto", { subtle: { timingSafeEqual: equal } });
      try {
        expect(timingSafeEqual("密钥", "a".repeat(300))).toBe(false);
        expect(equal).toHaveBeenCalledOnce();
        expect(equal.mock.calls[0]!.map((bytes) => bytes.byteLength)).toEqual([
          32, 32,
        ]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("returns true for equal strings", () => {
      expect(timingSafeEqual("abc", "abc")).toBe(true);
    });

    it("returns false for different strings", () => {
      expect(timingSafeEqual("abc", "abd")).toBe(false);
    });

    it("returns false for different lengths", () => {
      expect(timingSafeEqual("abc", "abcd")).toBe(false);
    });

    it("returns true for empty strings", () => {
      expect(timingSafeEqual("", "")).toBe(true);
    });
  });

  describe("verifyToken", () => {
    it("verifies matching tokens", () => {
      expect(verifyToken("my-secret-token", "my-secret-token")).toBe(true);
    });

    it("rejects mismatched tokens", () => {
      expect(verifyToken("wrong-token", "my-secret-token")).toBe(false);
    });
  });
});

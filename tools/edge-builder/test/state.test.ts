import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CURRENT_PROBE_VERSIONS,
  DEFAULT_PROBE_TTL_MS,
  PROBE_CACHE_FILE,
  PROBE_COOLDOWN_FILE,
  RUN_LOCK_FILE,
  RunLockError,
  StateError,
  acquireRunLock,
  createProbeCacheKey,
  createRunId,
  evaluateCooldownRemainingMs,
  inspectRunLock,
  listRunIds,
  loadProbeCache,
  readCachedProbe,
  readLastVerified,
  readProbeCacheEntry,
  readProbeCooldown,
  readRunArtifact,
  readRunArtifactText,
  readRunManifest,
  recordProbeActivity,
  verifyRunArtifacts,
  writeLastVerified,
  writeProbeCacheEntry,
  writeRunArtifacts,
} from "../src/state";

const dirs: string[] = [];

async function newStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "edge-builder-state-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  await once(child, "exit");
  if (child.pid === undefined) throw new Error("child has no pid");
  return child.pid;
}

function sha256(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

describe("state / run.lock single-instance ownership", () => {
  it("acquires exclusively, rejects a second owner, and releases idempotently", async () => {
    const dir = await newStateDir();
    const lock = await acquireRunLock(dir);
    expect(lock.pid).toBe(process.pid);
    expect(lock.token.length).toBeGreaterThan(20);
    expect((await inspectRunLock(dir)).status).toBe("active");
    await expect(acquireRunLock(dir)).rejects.toMatchObject({
      name: "RunLockError",
      code: "LOCK_HELD",
      holder: { pid: process.pid, token: lock.token },
    });
    await lock.release();
    expect((await inspectRunLock(dir)).status).toBe("none");
    await expect(readFile(join(dir, RUN_LOCK_FILE), "utf8")).rejects.toThrow();
    await lock.release(); // idempotent handle

    const again = await acquireRunLock(dir);
    expect(again.token).not.toBe(lock.token);
    await again.release();
  });

  it("cleans a stale lock whose PID has exited and records the new owner", async () => {
    const dir = await newStateDir();
    const oldPid = await deadPid();
    const stale = {
      schemaVersion: 1,
      pid: oldPid,
      token: "stale-owner-token",
      acquiredAt: "2000-01-01T00:00:00.000Z",
      hostname: "stale-host",
    };
    await writeFile(join(dir, RUN_LOCK_FILE), `${JSON.stringify(stale)}\n`);
    expect(await inspectRunLock(dir)).toMatchObject({
      status: "stale",
      payload: stale,
    });
    const lock = await acquireRunLock(dir);
    expect(lock.token).not.toBe("stale-owner-token");
    expect(lock.pid).toBe(process.pid);
    const written = JSON.parse(
      await readFile(join(dir, RUN_LOCK_FILE), "utf8"),
    ) as { pid: number; token: string };
    expect(written).toMatchObject({ pid: process.pid, token: lock.token });
    await lock.release();
  });

  it("contains concurrent acquisition to exactly one winner", async () => {
    const dir = await newStateDir();
    const results = await Promise.allSettled([
      acquireRunLock(dir),
      acquireRunLock(dir),
      acquireRunLock(dir),
    ]);
    const winners = results.filter(
      (
        entry,
      ): entry is PromiseFulfilledResult<
        Awaited<ReturnType<typeof acquireRunLock>>
      > => entry.status === "fulfilled",
    );
    expect(winners).toHaveLength(1);
    for (const loser of results) {
      if (loser.status === "rejected") {
        expect(loser.reason).toBeInstanceOf(RunLockError);
        expect((loser.reason as RunLockError).code).toBe("LOCK_HELD");
      }
    }
    await winners[0]?.value.release();
  });
});

describe("state / probe cache TTL, identity and privacy", () => {
  it("keys exactly by configFingerprint + probeVersion + probeType", () => {
    const base = {
      configFingerprint: "config-a",
      probeVersion: 1,
      probeType: "connectivity" as const,
    };
    const key = createProbeCacheKey(base);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(createProbeCacheKey({ ...base })).toBe(key);
    expect(
      createProbeCacheKey({ ...base, configFingerprint: "config-b" }),
    ).not.toBe(key);
    expect(createProbeCacheKey({ ...base, probeVersion: 2 })).not.toBe(key);
    expect(createProbeCacheKey({ ...base, probeType: "youtube" })).not.toBe(
      key,
    );
  });

  it("persists sanitized facts only, strips evidence/IP/credentials, and applies per-probe TTL", async () => {
    const dir = await newStateDir();
    const identity = {
      configFingerprint: "fp-node-1",
      probeVersion: CURRENT_PROBE_VERSIONS.connectivity,
      probeType: "connectivity" as const,
    };
    const observation = {
      state: "PASS" as const,
      facts: {
        latencyMs: 42,
        egressFingerprint: "abcd1234abcd1234",
        egressIp: "203.0.113.77",
        password: "CACHE_PASSWORD_SENTINEL",
        token: "CACHE_TOKEN_SENTINEL",
        url: "https://cache.example.invalid/sub?token=CACHE_TOKEN_SENTINEL",
        note: "observed via 2001:db8::1",
      },
      evidence: { rawBody: "RAW_BODY_SENTINEL", ip: "203.0.113.77" },
    };
    const entry = await writeProbeCacheEntry(dir, identity, observation, {
      now: 1_000,
    });
    expect(entry?.expiresAt).toBe(1_000 + DEFAULT_PROBE_TTL_MS.connectivity);
    const raw = await readFile(join(dir, PROBE_CACHE_FILE), "utf8");
    for (const sentinel of [
      "203.0.113.77",
      "CACHE_PASSWORD_SENTINEL",
      "CACHE_TOKEN_SENTINEL",
      "RAW_BODY_SENTINEL",
      "2001:db8::1",
      "evidence",
      "egressIp",
      "password",
      "token",
      "url",
    ]) {
      expect(raw).not.toContain(sentinel);
    }
    expect(raw).toContain("egressFingerprint");
    expect(raw).toContain("abcd1234abcd1234");

    const cached = await readCachedProbe<Record<string, unknown>>(
      dir,
      identity,
      {
        now: 1_500,
      },
    );
    expect(cached).toEqual({
      state: "PASS",
      facts: {
        latencyMs: 42,
        egressFingerprint: "abcd1234abcd1234",
        note: "observed via <redacted-ip>",
      },
    });
    expect(cached).not.toHaveProperty("evidence");
    expect(
      await readCachedProbe(dir, identity, {
        now: 1_000 + DEFAULT_PROBE_TTL_MS.connectivity - 1,
      }),
    ).not.toBeNull();
    expect(
      await readCachedProbe(dir, identity, {
        now: 1_000 + DEFAULT_PROBE_TTL_MS.connectivity,
      }),
    ).toBeNull();

    const otherProbe = {
      ...identity,
      probeType: "youtube" as const,
    };
    await writeProbeCacheEntry(
      dir,
      otherProbe,
      {
        state: "PASS",
        facts: { ttfbMs: 120, gl: "RU", premiumUnavailable: true },
      },
      { now: 1_000 },
    );
    expect(DEFAULT_PROBE_TTL_MS.youtube).not.toBe(
      DEFAULT_PROBE_TTL_MS.connectivity,
    );
    expect(
      await readProbeCacheEntry(dir, otherProbe, {
        now: 1_000 + DEFAULT_PROBE_TTL_MS.youtube - 1,
      }),
    ).not.toBeNull();
    expect(
      await readProbeCacheEntry(dir, otherProbe, {
        now: 1_000 + DEFAULT_PROBE_TTL_MS.youtube,
      }),
    ).toBeNull();
  });

  it("misses on config/version/probe changes and prunes expired entries on the next write", async () => {
    const dir = await newStateDir();
    const identity = {
      configFingerprint: "fp-a",
      probeVersion: 1,
      probeType: "ipMeta" as const,
    };
    await writeProbeCacheEntry(
      dir,
      identity,
      { state: "PASS" },
      { now: 10_000, ttlMs: 100 },
    );
    expect(
      await readProbeCacheEntry(
        dir,
        { ...identity, configFingerprint: "fp-b" },
        { now: 10_001 },
      ),
    ).toBeNull();
    expect(
      await readProbeCacheEntry(
        dir,
        { ...identity, probeVersion: 2 },
        { now: 10_001 },
      ),
    ).toBeNull();
    expect(
      await readProbeCacheEntry(
        dir,
        { ...identity, probeType: "google" },
        { now: 10_001 },
      ),
    ).toBeNull();
    await writeProbeCacheEntry(
      dir,
      { ...identity, probeType: "google" },
      { state: "PASS" },
      { now: 10_200, ttlMs: 100 },
    );
    const cache = await loadProbeCache(dir);
    expect(Object.keys(cache.entries)).toHaveLength(1);
    expect(Object.values(cache.entries)[0]).toMatchObject({
      probeType: "google",
      configFingerprint: "fp-a",
    });
  });

  it("never persists UNKNOWN or SKIPPED observations and bumps youtube to 3 / gemini to 2", async () => {
    expect(CURRENT_PROBE_VERSIONS.youtube).toBe(3);
    expect(CURRENT_PROBE_VERSIONS.gemini).toBe(2);
    const dir = await newStateDir();
    const identity = {
      configFingerprint: "fp-unknown",
      probeVersion: CURRENT_PROBE_VERSIONS.gemini,
      probeType: "gemini" as const,
    };
    const unknownEntry = await writeProbeCacheEntry(
      dir,
      identity,
      { state: "UNKNOWN", facts: { reason: "network" } },
      { now: 20_000 },
    );
    expect(unknownEntry).toBeNull();
    const skippedEntry = await writeProbeCacheEntry(
      dir,
      identity,
      { state: "SKIPPED", facts: { reason: "google-not-pass" } },
      { now: 20_000 },
    );
    expect(skippedEntry).toBeNull();
    expect(await readCachedProbe(dir, identity, { now: 20_001 })).toBeNull();
    const cache = await loadProbeCache(dir);
    expect(Object.keys(cache.entries)).toEqual([]);

    const failEntry = await writeProbeCacheEntry(
      dir,
      identity,
      { state: "FAIL", facts: { reason: "faq-or-support-redirect" } },
      { now: 20_000 },
    );
    expect(failEntry?.observation.state).toBe("FAIL");
    expect(await readCachedProbe(dir, identity, { now: 20_001 })).toMatchObject(
      { state: "FAIL" },
    );
  });

  it("enforces anti-risk-control DEFAULT_PROBE_TTL_MS >= 60m across every probe type", () => {
    const MIN_TTL_MS = 60 * 60_000;
    const expectedProbes = [
      "connectivity",
      "youtube",
      "ipMeta",
      "google",
      "gemini",
      "chatgpt",
      "udp",
    ] as const;
    expect(Object.keys(DEFAULT_PROBE_TTL_MS).sort()).toEqual(
      [...expectedProbes].sort(),
    );
    for (const [probeType, ttlMs] of Object.entries(DEFAULT_PROBE_TTL_MS)) {
      expect(ttlMs, `${probeType} default TTL must be >= 60m`).toBeGreaterThanOrEqual(
        MIN_TTL_MS,
      );
    }
    expect(DEFAULT_PROBE_TTL_MS.youtube).toBeGreaterThanOrEqual(2 * MIN_TTL_MS);
    expect(DEFAULT_PROBE_TTL_MS.ipMeta).toBeGreaterThanOrEqual(6 * MIN_TTL_MS);
  });

  it("persists and evaluates 24h cooldown ledger in probe-cooldown.json independently per provider", async () => {
    const dir = await newStateDir();
    expect(await readProbeCooldown(dir)).toEqual({ schemaVersion: 1 });

    const t0 = Date.UTC(2026, 11, 30, 8, 0, 0);
    const COOLDOWN_24H_MS = 24 * 60 * 60_000;

    // Recording Flower updates only Flower; zero IMM count must not stamp IMM.
    const afterFlower = await recordProbeActivity(dir, {
      flowerProbedCount: 12,
      immProbedCount: 0,
      now: t0,
    });
    expect(afterFlower).toEqual({
      schemaVersion: 1,
      lastFlowerProbeAt: new Date(t0).toISOString(),
      lastFlowerProbedCount: 12,
    });
    expect(await readProbeCooldown(dir)).toEqual(afterFlower);
    expect(
      evaluateCooldownRemainingMs(
        afterFlower.lastFlowerProbeAt,
        COOLDOWN_24H_MS,
        t0 + 60 * 60_000,
      ),
    ).toBe(23 * 60 * 60_000);
    expect(
      evaluateCooldownRemainingMs(
        afterFlower.lastFlowerProbeAt,
        COOLDOWN_24H_MS,
        t0 + COOLDOWN_24H_MS,
      ),
    ).toBe(0);

    // Recording IMM later preserves Flower's earlier timestamp.
    const t1 = t0 + 3 * 60 * 60_000;
    const afterImm = await recordProbeActivity(dir, {
      immProbedCount: 6,
      now: t1,
    });
    expect(afterImm).toEqual({
      schemaVersion: 1,
      lastFlowerProbeAt: new Date(t0).toISOString(),
      lastFlowerProbedCount: 12,
      lastImmProbeAt: new Date(t1).toISOString(),
      lastImmProbedCount: 6,
    });
    expect(await readProbeCooldown(dir)).toEqual(afterImm);

    // Zero-count update is a no-op and preserves persisted timestamps.
    const noOp = await recordProbeActivity(dir, {
      flowerProbedCount: 0,
      immProbedCount: 0,
      now: t1 + 60_000,
    });
    expect(noOp).toEqual(afterImm);

    // Corrupt cooldown ledger degrades cleanly to empty schemaVersion 1.
    await writeFile(join(dir, PROBE_COOLDOWN_FILE), "{corrupt");
    expect(await readProbeCooldown(dir)).toEqual({ schemaVersion: 1 });
  });

  it("fails closed with StateError on corrupt cache JSON/structure", async () => {
    const dir = await newStateDir();
    await writeFile(join(dir, PROBE_CACHE_FILE), "{not-json");
    await expect(loadProbeCache(dir)).rejects.toMatchObject({
      name: "StateError",
      code: "CACHE_CORRUPT",
    });
    await writeFile(
      join(dir, PROBE_CACHE_FILE),
      '{"schemaVersion":1,"entries":[]}',
    );
    await expect(loadProbeCache(dir)).rejects.toMatchObject({
      code: "CACHE_CORRUPT",
    });
  });
});

describe("state / last-verified and immutable run artifacts", () => {
  it("round-trips last-verified.json atomically and rejects missing/corrupt states", async () => {
    const dir = await newStateDir();
    expect(await readLastVerified(dir)).toBeNull();
    const state = {
      schemaVersion: 1 as const,
      verifiedAt: "2026-01-02T03:04:05.000Z",
      mainVersion: "version-123",
      selections: { edge01: { flowerLowMultiplier: [], immFallback: [] } },
    };
    await writeLastVerified(dir, state);
    expect(await readLastVerified(dir)).toEqual(state);
    expect(
      (await readdir(dir)).filter((name) => name.includes(".tmp")),
    ).toEqual([]);
    await writeFile(join(dir, "last-verified.json"), '{"schemaVersion":2}');
    await expect(readLastVerified(dir)).rejects.toMatchObject({
      code: "LAST_VERIFIED_CORRUPT",
    });
  });

  it("writes an immutable manifest + artifacts, reads them back, and detects tampering", async () => {
    const dir = await newStateDir();
    const runId = createRunId(new Date("2026-12-25T12:00:00.000Z"));
    expect(runId).toMatch(/^20261225T120000Z-[0-9a-f]{8}$/);
    const manifest = await writeRunArtifacts(dir, {
      runId,
      createdAt: "2026-12-25T12:00:00.000Z",
      baselineMainVersion: "base-version-7",
      policyVersion: 1,
      planStatus: "degraded",
      inputDigests: {
        policy: "policy-sha",
        mainSource: "main-sha",
        providers: { flower: "flower-sha", imm: "imm-sha" },
      },
      artifacts: [
        { path: "report.md", content: "# 报告\n" },
        { path: "plan.json", content: '{"status":"degraded"}\n' },
        { path: "logs/probe-counts.json", content: '{"imm":2}\n' },
      ],
    });
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      kind: "edge-builder-run-manifest",
      runId,
      createdAt: "2026-12-25T12:00:00.000Z",
      baselineMainVersion: "base-version-7",
      policyVersion: 1,
      planStatus: "degraded",
      inputDigests: {
        policy: "policy-sha",
        mainSource: "main-sha",
        providers: { flower: "flower-sha", imm: "imm-sha" },
      },
    });
    expect(manifest.artifacts.map((artifact) => artifact.path)).toEqual([
      "logs/probe-counts.json",
      "plan.json",
      "report.md",
    ]);
    const report = manifest.artifacts.find(
      (artifact) => artifact.path === "report.md",
    );
    expect(report).toEqual({
      path: "report.md",
      sha256: sha256("# 报告\n"),
      bytes: Buffer.byteLength("# 报告\n", "utf8"),
    });
    expect(await readRunManifest(dir, runId)).toEqual(manifest);
    expect(await listRunIds(dir)).toEqual([runId]);
    expect(await readRunArtifactText(dir, runId, "report.md")).toBe("# 报告\n");
    expect(
      Buffer.from(await readRunArtifact(dir, runId, "plan.json")).toString(
        "utf8",
      ),
    ).toBe('{"status":"degraded"}\n');
    expect(await verifyRunArtifacts(dir, runId)).toEqual({
      ok: true,
      issues: [],
    });

    // Immutability: same run-id cannot be overwritten even with identical data.
    await expect(
      writeRunArtifacts(dir, {
        runId,
        policyVersion: 1,
        planStatus: "degraded",
        inputDigests: manifest.inputDigests,
        artifacts: [{ path: "report.md", content: "overwrite" }],
      }),
    ).rejects.toMatchObject({ name: "StateError", code: "RUN_EXISTS" });

    const target = join(dir, "runs", runId, "plan.json");
    await writeFile(target, "tampered");
    await expect(
      readRunArtifact(dir, runId, "plan.json"),
    ).rejects.toMatchObject({
      code: "ARTIFACT_INTEGRITY",
    });
    const verified = await verifyRunArtifacts(dir, runId);
    expect(verified.ok).toBe(false);
    expect(verified.issues[0]).toContain("plan.json");
  });

  it("rejects traversal, reserved/duplicate artifact paths and invalid run ids", async () => {
    const dir = await newStateDir();
    const base = {
      policyVersion: 1,
      planStatus: "ok" as const,
      inputDigests: {
        policy: null,
        mainSource: null,
        providers: { flower: null, imm: null },
      },
    };
    for (const path of [
      "../escape",
      "a/../../escape",
      "/absolute",
      "a\\b",
      "manifest.json",
      "a//b",
      "a/./b",
    ]) {
      await expect(
        writeRunArtifacts(dir, {
          ...base,
          artifacts: [{ path, content: "x" }],
        }),
      ).rejects.toMatchObject({
        name: "StateError",
        code: "ARTIFACT_PATH_INVALID",
      });
    }
    await expect(
      writeRunArtifacts(dir, {
        ...base,
        runId: "../bad",
        artifacts: [],
      }),
    ).rejects.toMatchObject({ code: "RUN_ID_INVALID" });
    await expect(
      writeRunArtifacts(dir, {
        ...base,
        artifacts: [
          { path: "a.txt", content: "one" },
          { path: "a.txt", content: "two" },
        ],
      }),
    ).rejects.toMatchObject({ code: "ARTIFACT_DUPLICATE" });
    expect(await listRunIds(dir)).toEqual([]);
    const leftovers = await readdir(dir, { recursive: true });
    expect(leftovers.some((entry) => String(entry).includes(".staging-"))).toBe(
      false,
    );
  });

  it("maps a missing run/artifact to explicit StateError codes", async () => {
    const dir = await newStateDir();
    await expect(readRunManifest(dir, "does-not-exist")).rejects.toMatchObject({
      code: "RUN_NOT_FOUND",
    });
    const manifest = await writeRunArtifacts(dir, {
      runId: "run-one",
      policyVersion: 1,
      planStatus: "ok",
      inputDigests: {
        policy: null,
        mainSource: null,
        providers: { flower: null, imm: null },
      },
      artifacts: [{ path: "report.md", content: "x" }],
    });
    expect(manifest.runId).toBe("run-one");
    await expect(
      readRunArtifact(dir, "run-one", "missing.md"),
    ).rejects.toMatchObject({
      code: "ARTIFACT_NOT_FOUND",
    });
    expect(StateError).toBeDefined();
  });
});

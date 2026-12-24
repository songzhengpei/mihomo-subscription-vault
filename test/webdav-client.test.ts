import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listFiles,
  pullBackup,
  pushBackup,
  testConnection,
  validateWebDAVRemotePath,
} from "../src/services/webdav-client.ts";

const config = {
  url: "https://dav.example/dav/",
  username: "测试",
  password: "密碼🔑",
  remotePath: "/vault",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WebDAV client", () => {
  it.each(["vault", "/vault", "/vault/", "/vault/legacy.zip"])(
    "uses the same directory for all operations with %s",
    async (remotePath) => {
      const fetch = vi.fn(
        async (_url: string, _init: RequestInit) => new Response("ok"),
      );
      vi.stubGlobal("fetch", fetch);
      const settings = { ...config, remotePath };
      expect(await testConnection(settings)).toEqual({ ok: true });
      expect(await pushBackup(settings, new Uint8Array([1]))).toEqual({
        ok: true,
      });
      expect((await pullBackup(settings, "备份.zip")).ok).toBe(true);
      const dir = config.url + "vault";
      expect(fetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual(
        [
          [dir, "PROPFIND"],
          [dir, "MKCOL"],
          [
            expect.stringMatching(
              /^https:\/\/dav\.example\/dav\/vault\/O-worker-backup-\d{14}\.zip$/,
            ),
            "PUT",
          ],
          [dir + "/" + encodeURIComponent("备份.zip"), "GET"],
        ],
      );
      for (const [, init] of fetch.mock.calls) {
        expect(init.signal).toBeInstanceOf(AbortSignal);
        expect(init.redirect).toBe("manual");
        const auth = new Headers(init.headers).get("Authorization")!;
        expect(Buffer.from(auth.slice(6), "base64").toString("utf8")).toBe(
          config.username + ":" + config.password,
        );
      }
    },
  );

  it("does not replace another ZIP uploaded in the same second", async () => {
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(null, { status: 412 }),
    );
    vi.stubGlobal("fetch", fetch);
    const result = await pushBackup(config, new Uint8Array([1]), true);
    expect(
      new Headers(fetch.mock.calls[0]![1].headers).get("If-None-Match"),
    ).toBe("*");
    expect(result).toEqual({
      ok: false,
      error: "同名备份已存在，请稍后重新推送",
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("rejects unsafe stored paths, credentials in URLs, non-HTTPS and internal destinations before fetch", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const remotePath of [
      "..",
      "/../x",
      "/ok/.. ",
      "/ok/..%20",
      "/ok/%2e%2E/legacy.zip",
      "/ok/%252e%252e/x",
      "/ok%2f..%2f",
      "/ok/..\\x",
      "/ok/%255c..",
      "//elsewhere",
      "/ok?query",
      "/ok#fragment",
      "/ok/%zz",
    ]) {
      expect(validateWebDAVRemotePath(remotePath)).toBeTruthy();
      expect((await listFiles({ ...config, remotePath })).ok).toBe(false);
    }
    for (const url of [
      "https://127.0.0.1/",
      "https://user@dav.example",
      "http://dav.example",
      "https://dav.example/?dir=x",
    ]) {
      expect(
        (await pushBackup({ ...config, url }, new Uint8Array([1]), true)).ok,
      ).toBe(false);
    }
    for (const name of ["../x.zip", "%252e%252e%252fx.zip", "..\\x.zip"])
      expect((await pullBackup(config, name)).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lists valid backups newest first regardless of the weekday, placing missing dates last", async () => {
    const response = (name: string, date: string) =>
      "<D:response><D:href>/vault/" +
      name +
      "</D:href><D:getlastmodified>" +
      date +
      "</D:getlastmodified></D:response>";
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            response("unknown.zip", "") +
              response("old.zip", "Wed, 03 Jun 2026 09:00:00 GMT") +
              response("new.zip", "Fri, 05 Jun 2026 09:00:00 GMT"),
            { status: 207 },
          ),
        ),
    );
    const result = await listFiles(config);
    expect(result.ok && result.files.map((f) => f.name)).toEqual([
      "new.zip",
      "old.zip",
      "unknown.zip",
    ]);
  });

  it("bounds error bodies and cancels oversized and redirect responses", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const status of [502, 307]) {
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode("a".repeat(6000) + "never read"),
          );
        },
        cancel,
      });
      fetch.mockResolvedValueOnce(new Response(body, { status }));
      const result = await pullBackup({
        ...config,
        remotePath: "/vault/legacy.zip",
      });
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error?.length).toBeLessThan(4200);
      expect(!result.ok && result.error).not.toContain("never read");
      expect(cancel).toHaveBeenCalledOnce();
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

it("does not accept an access denial or an incomplete backup", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response("zip", { status: 206 })),
  );
  expect((await testConnection(config)).ok).toBe(false);
  expect((await pullBackup(config, "backup.zip")).ok).toBe(false);
});

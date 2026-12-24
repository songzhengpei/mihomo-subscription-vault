import { describe, expect, it, vi } from "vitest";
import { handleApi } from "../src/routes/api.ts";
import { getWebDAVConfig, saveWebDAVConfig } from "../src/services/storage.ts";
import { fixture } from "./shadowrocket-fixture.ts";

vi.mock("@cloudflare/puppeteer", () => ({ default: {} }));

const secret = "webdav-test-instance-secret-0123456789";
const key = "config/webdav.json";
const config = {
  url: "https://dav.example/dav/",
  username: "备份账号",
  password: "private-password",
  remotePath: "/backups/old.zip",
};
const masked = { ...config, password: "***" };

function setup() {
  const { env, store } = fixture();
  env.INSTANCE_SECRET = secret;
  async function api(path: string, method = "GET", body?: unknown) {
    return (await handleApi(
      new Request("https://vault.example" + path, {
        method,
        headers: { Authorization: "Bearer " + env.ADMIN_TOKEN },
        body: JSON.stringify(body),
      }),
      env,
      path,
    ))!;
  }
  return {
    env,
    store,
    api,
    save: (body: unknown) => api("/api/webdav/config", "POST", body),
  };
}

describe("WebDAV configuration", () => {
  it("masks legacy plaintext and upgrades on save with independent keys and fresh IVs", async () => {
    const { store, env, api, save } = setup();
    await store.put(key, JSON.stringify(config));
    env.INSTANCE_SECRET = undefined;
    expect(await (await api("/api/webdav/config")).json()).toEqual({
      ok: true,
      data: masked,
    });
    expect(await (await store.get(key))!.json()).toEqual(config);
    env.INSTANCE_SECRET = secret;
    const remotePath = "/新目录/";
    expect((await save({ ...masked, remotePath })).status).toBe(200);
    const object = (await store.get(key))!;
    const envelope = await object.json();
    expect(envelope).toMatchObject({
      schemaVersion: 1,
      algorithm: "AES-GCM",
      kdf: "HKDF-SHA256",
      info: "msv/webdav-config/v1",
    });
    for (const value of [...Object.values(config), remotePath])
      expect(await object.text()).not.toContain(value);
    expect(await getWebDAVConfig(store.bucket, secret)).toEqual({
      ...config,
      remotePath,
    });
    expect((await save({ ...masked, remotePath })).status).toBe(200);
    const second = await (await store.get(key))!.json();
    expect(second.iv).not.toBe(envelope.iv);
    expect(second.ciphertext).not.toBe(envelope.ciphertext);
    expect(await (await api("/api/webdav/config")).json()).toEqual({
      ok: true,
      data: { ...masked, remotePath },
    });
  });

  it("rejects masked credentials on first save and on changes to either endpoint or identity", async () => {
    const { store, save } = setup();
    expect((await save(masked)).status).toBe(400);
    expect(await store.head(key)).toBeNull();
    expect((await save(config)).status).toBe(200);
    for (const change of [
      { url: "https://other.example/" },
      { url: config.url + "different/" },
      { username: "new" },
    ]) {
      const response = await save({ ...masked, ...change });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("重新输入密码");
    }
    expect(await getWebDAVConfig(store.bucket, secret)).toEqual(config);
    const replacement = {
      ...config,
      username: "new",
      password: "new-password",
    };
    expect((await save(replacement)).status).toBe(200);
    expect(await getWebDAVConfig(store.bucket, secret)).toEqual(replacement);
  });

  it("blocks invalid settings before writing", async () => {
    const { store, save } = setup();
    for (const remotePath of ["../file", "/ok/%252e%252e/", "/dir%2F..", 1, ""])
      expect((await save({ ...config, remotePath })).status).toBe(400);
    for (const url of [
      "https://localhost./",
      "http://dav.example",
      "https://user:pw@dav.example/",
    ])
      expect((await save({ ...config, url })).status).toBe(400);
    expect((await save(null)).status).toBe(400);
    expect(await store.head(key)).toBeNull();
  });

  it("never writes plaintext without a usable secret", async () => {
    const { env, store, save } = setup();
    for (const value of [undefined, "short"]) {
      env.INSTANCE_SECRET = value;
      expect((await save(config)).status).toBe(503);
      await expect(
        saveWebDAVConfig(store.bucket, config, value),
      ).rejects.toThrow();
      expect(await store.head(key)).toBeNull();
    }
  });

  it("fails closed on a changed secret or corrupted envelope without leaking or overwriting credentials", async () => {
    const { env, store, api, save } = setup();
    await save(config);
    env.INSTANCE_SECRET = secret + "-changed";
    const response = await api("/api/webdav/config");
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(secret);
    expect((await save(masked)).status).toBe(503);
    expect(await getWebDAVConfig(store.bucket, secret)).toEqual(config);
    env.INSTANCE_SECRET = secret;
    const envelope = await (await store.get(key))!.json();
    for (const change of [
      { info: "msv/llm-credential/v1" },
      { ciphertext: envelope.ciphertext.slice(2) },
      { iv: "bad", ...config },
    ]) {
      await store.put(key, JSON.stringify({ ...envelope, ...change }));
      expect((await api("/api/webdav/list")).status).toBe(503);
      expect((await save(masked)).status).toBe(503);
    }
  });
});

describe("staging request IDs", () => {
  it("rejects malformed IDs without reading or deleting objects", async () => {
    const { store, api } = setup();
    const get = vi.spyOn(store, "get");
    const del = vi.spyOn(store, "delete");
    for (const id of [
      "abc",
      "ABCDEF1234567890",
      "123456789abcdefg",
      "0123456789abcdef0",
      "abc%2Fdef",
      "abc%22",
    ]) {
      const path = "/api/providers/demo/staging/" + id;
      for (const result of [
        await api(path + "/raw"),
        await api(path, "DELETE"),
      ]) {
        expect(result.status).toBe(400);
        expect(await result.json()).toMatchObject({
          error: { code: "INVALID_REQUEST_ID" },
        });
      }
    }
    expect(get).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  it("downloads and deletes a valid failed snapshot", async () => {
    const { store, api } = setup();
    const base = "providers/demo/staging/0123456789abcdef";
    await store.put(base + ".json", JSON.stringify({ status: "failed" }));
    await store.put(base + ".raw", "raw text");
    expect(await (await api("/api/" + base + "/raw")).text()).toBe("raw text");
    expect((await api("/api/" + base, "DELETE")).status).toBe(200);
    expect(store.values.size).toBe(0);
  });
});

it("does not implicitly restore an old configured ZIP after an invalid request", async () => {
  const { api, save } = setup();
  await save(config);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  try {
    for (const data of [undefined, null, {}, { fileName: "" }])
      expect((await api("/api/webdav/pull", "POST", data)).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

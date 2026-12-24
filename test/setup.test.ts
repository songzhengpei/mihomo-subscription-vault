import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types.ts";
import { handleSetupRoute } from "../src/routes/setup.ts";
import { resolveRuntimeEnv } from "../src/services/instance-config.ts";
import worker from "../src/index.ts";

class MockR2Bucket {
  private readonly store = new Map<string, string>();

  async head(key: string): Promise<{ key: string } | null> {
    return this.store.has(key) ? { key } : null;
  }

  async get(key: string): Promise<unknown> {
    const text = this.store.get(key);
    if (text === undefined) return null;
    return {
      key,
      async json() {
        return JSON.parse(text);
      },
      async text() {
        return text;
      },
    };
  }

  async put(
    key: string,
    value: string,
    options?: { onlyIf?: { etagDoesNotMatch?: string } },
  ): Promise<{ key: string } | null> {
    if (options?.onlyIf?.etagDoesNotMatch === "*" && this.store.has(key)) {
      return null;
    }
    this.store.set(key, value);
    return { key };
  }

  rawValues(): string {
    return [...this.store.values()].join("\n");
  }
}

function makeEnv(bucket: MockR2Bucket, secret?: string): Env {
  return {
    SUBSCRIPTION_BUCKET: bucket as unknown as R2Bucket,
    INSTANCE_SECRET: secret,
    ADMIN_TOKEN: "",
    DOWNLOAD_TOKEN: "",
  };
}

function setupRequest(body: Record<string, unknown>): Request {
  return new Request("https://vault.example/api/setup", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://vault.example",
    },
    body: JSON.stringify(body),
  });
}

describe("first-run setup", () => {
  const executionContext = {
    waitUntil() {},
    passThroughOnException() {},
  } as unknown as ExecutionContext;

  it("explains when INSTANCE_SECRET is missing", async () => {
    const env = makeEnv(new MockR2Bucket());
    const response = await handleSetupRoute(
      new Request("https://vault.example/setup"),
      env,
      "/setup",
    );

    expect(response?.status).toBe(200);
    const setup = await response?.text();
    expect(setup).toContain("部署缺少 INSTANCE_SECRET");
    expect(setup).toContain("<title>初始化 · 统一订阅中心</title>");
    expect(setup).toContain("统一订阅中心</span>");
    expect(await resolveRuntimeEnv(env, "https://vault.example")).toEqual({
      configured: false,
      reason: "INSTANCE_SECRET_REQUIRED",
    });
  });

  it("copies each displayed token on demand, showing feedback even without clipboard access", async () => {
    const response = await handleSetupRoute(
      new Request("https://vault.example/setup"),
      makeEnv(new MockR2Bucket(), "s".repeat(32)),
      "/setup",
    );
    const html = await response!.text();
    const buttons = [...html.matchAll(/data-copy="([^"]+)"/g)].map(
      ([, copy]) => ({
        dataset: { copy },
        disabled: false,
        textContent: "复制",
        addEventListener: vi.fn(),
      }),
    );
    expect(buttons.map((button) => button.dataset.copy)).toEqual([
      "admin-token",
      "download-token",
    ]);
    const writeText = vi.fn();
    const doc = {
      getElementById: (id: string) => ({
        textContent: id + "-value",
        addEventListener: vi.fn(),
      }),
      querySelectorAll: () => buttons,
    };
    const script = html.split("<script>")[1]!.split("</script>")[0]!;
    expect(script).not.toMatch(/localStorage|sessionStorage/);
    new Function("document", "navigator", "setTimeout", script)(
      doc,
      { clipboard: { writeText } },
      vi.fn(),
    );
    expect(writeText).not.toHaveBeenCalled();
    for (const button of buttons) {
      const [kind, click] = button.addEventListener.mock.calls[0]!;
      expect(kind).toBe("click");
      await click();
      expect(writeText).toHaveBeenLastCalledWith(
        button.dataset.copy + "-value",
      );
      expect(button.textContent).toBe("已复制");
      writeText.mockRejectedValueOnce(new Error("not allowed"));
      await click();
      expect(button.textContent).toBe("请手动复制");
      expect(button.disabled).toBe(false);
    }
  });

  it("limits setup by IP before parsing or verifying the secret", async () => {
    const bucket = new MockR2Bucket();
    const env = makeEnv(bucket, "a".repeat(48));
    const limit = vi.fn().mockResolvedValue({ success: false });
    env.LOGIN_RATE_LIMITER = { limit } as RateLimit;
    const request = setupRequest({});
    request.headers.set("CF-Connecting-IP", "203.0.113.10");
    const response = await handleSetupRoute(request, env, "/api/setup");
    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBe("60");
    expect(limit).toHaveBeenCalledWith({ key: "admin-setup:203.0.113.10" });
    expect(request.bodyUsed).toBe(false);
    expect(bucket.rawValues()).toBe("");
  });

  it("fails closed when the configured limiter is unavailable", async () => {
    const env = makeEnv(new MockR2Bucket(), "a".repeat(48));
    env.LOGIN_RATE_LIMITER = {
      limit: async () => {
        throw new Error("unavailable");
      },
    } as RateLimit;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await handleSetupRoute(
        setupRequest({}),
        env,
        "/api/setup",
      );
      expect(response?.status).toBe(503);
      expect(log).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it("rejects an incorrect instance secret", async () => {
    const env = makeEnv(new MockR2Bucket(), "a".repeat(48));
    const response = await handleSetupRoute(
      setupRequest({
        instanceSecret: "b".repeat(48),
        username: "admin",
        password: "a-strong-password",
      }),
      env,
      "/api/setup",
    );

    expect(response?.status).toBe(401);
    expect(await response?.json()).toMatchObject({
      error: { code: "INVALID_SECRET" },
    });
  });

  it("creates encrypted credentials once and resolves a usable runtime env", async () => {
    const bucket = new MockR2Bucket();
    const instanceSecret = "correct-instance-secret-with-more-than-32-bytes";
    const env = makeEnv(bucket, instanceSecret);
    const requestBody = {
      instanceSecret,
      username: "vault-admin",
      password: "a-strong-password",
    };
    const response = await handleSetupRoute(
      setupRequest(requestBody),
      env,
      "/api/setup",
    );
    const body = (await response?.json()) as {
      ok: boolean;
      data: { adminToken: string; downloadToken: string };
    };

    expect(response?.status).toBe(201);
    expect(body.ok).toBe(true);
    expect(body.data.adminToken).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(body.data.downloadToken).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(bucket.rawValues()).not.toContain(requestBody.username);
    expect(bucket.rawValues()).not.toContain(requestBody.password);
    expect(bucket.rawValues()).not.toContain(body.data.adminToken);
    expect(bucket.rawValues()).not.toContain(body.data.downloadToken);

    const runtime = await resolveRuntimeEnv(env, "https://vault.example");
    expect(runtime.configured).toBe(true);
    if (runtime.configured) {
      expect(runtime.env.ADMIN_USERNAME).toBe("vault-admin");
      expect(runtime.env.ADMIN_TOKEN).toBe(body.data.adminToken);
      expect(runtime.env.DOWNLOAD_TOKEN).toBe(body.data.downloadToken);
      expect(runtime.env.PUBLIC_BASE_URL).toBe("https://vault.example");
      expect(runtime.env.ADMIN_PASSWORD_HASH).toMatch(/^pbkdf2-sha256\$/);
    }

    const second = await handleSetupRoute(
      setupRequest(requestBody),
      env,
      "/api/setup",
    );
    expect(second?.status).toBe(409);

    const setupPage = await handleSetupRoute(
      new Request("https://vault.example/setup"),
      env,
      "/setup",
    );
    expect(setupPage?.status).toBe(302);
    expect(setupPage?.headers.get("Location")).toBe(
      "https://vault.example/admin",
    );
  });

  it("keeps the legacy secret configuration fully compatible", async () => {
    const env: Env = {
      SUBSCRIPTION_BUCKET: new MockR2Bucket() as unknown as R2Bucket,
      ADMIN_TOKEN: "admin-token",
      DOWNLOAD_TOKEN: "download-token",
      ADMIN_USERNAME: "admin",
      ADMIN_PASSWORD_HASH:
        "pbkdf2-sha256$100000$MTIzNDU2Nzg5MDEyMzQ1Ng$RIq8kG7ZqvJOcPFM7E9pCi58uOPmH2B2j9yJ4rEGV1w",
      SESSION_SECRET: "session-secret-with-at-least-32-bytes",
    };

    const runtime = await resolveRuntimeEnv(env, "https://vault.example");
    expect(runtime).toMatchObject({
      configured: true,
      env: {
        ADMIN_TOKEN: "admin-token",
        DOWNLOAD_TOKEN: "download-token",
        PUBLIC_BASE_URL: "https://vault.example",
      },
    });
  });

  it("completes the redirect, setup, and browser login flow", async () => {
    const bucket = new MockR2Bucket();
    const instanceSecret = "browser-flow-instance-secret-at-least-32-bytes";
    const env = makeEnv(bucket, instanceSecret);

    const beforeSetup = await worker.fetch(
      new Request("https://vault.example/admin"),
      env,
      executionContext,
    );
    expect(beforeSetup.status).toBe(302);
    expect(beforeSetup.headers.get("Location")).toBe(
      "https://vault.example/setup",
    );

    const setup = await worker.fetch(
      setupRequest({
        instanceSecret,
        username: "admin",
        password: "a-strong-password",
      }),
      env,
      executionContext,
    );
    expect(setup.status).toBe(201);

    const visit = (cookie: string) =>
      worker.fetch(
        new Request("https://vault.example/admin", {
          headers: { Cookie: cookie },
        }),
        env,
        executionContext,
      );
    for (const cookie of ["", "__Host-msv_admin_session=payload.invalid"]) {
      const response = await visit(cookie);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const html = await response.text();
      expect(html).toContain('id="auth-form"');
      expect(html).not.toContain('id="main-screen"');
    }

    const login = await worker.fetch(
      new Request("https://vault.example/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://vault.example",
        },
        body: JSON.stringify({
          username: "admin",
          password: "a-strong-password",
        }),
      }),
      env,
      executionContext,
    );
    expect(login.status).toBe(200);
    expect(login.headers.get("Set-Cookie")).toContain(
      "__Host-msv_admin_session=",
    );
    const admin = await visit(login.headers.get("Set-Cookie")!.split(";")[0]!);
    expect(admin.headers.get("Cache-Control")).toBe("no-store");
    expect(await admin.text()).toContain('id="main-screen"');
  });
});

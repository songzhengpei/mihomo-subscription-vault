import { describe, expect, it, vi } from "vitest";
import { workspaceScript } from "../src/ui/workspace-client.ts";
import { getAdminHtml } from "../src/ui/admin-html.ts";

function fixture() {
  // Run the same functions embedded in the admin page. Model the browser's
  // retargeted click separately from the endpoints of the pointer gesture.
  const listeners = new Map<string, (event: object) => void>();
  const panel = {
    classList: { contains: () => true },
    addEventListener: (type: string, handler: (event: object) => void) =>
      listeners.set(type, handler),
    querySelector: () => null,
  };
  const field = { matches: () => false };
  let hit: object = panel;
  const dismiss = vi.fn();
  const code = workspaceScript.slice(
    workspaceScript.indexOf("const modalSaves ="),
    workspaceScript.indexOf("function dismissModal("),
  );
  const bind = new Function(
    "document",
    "byId",
    "dismissModal",
    code +
      "return { reset: bindModalEvents(byId('test')), track: () => trackModalSave('test') };",
  );
  const { reset, track } = bind(
    { elementFromPoint: () => hit },
    () => panel,
    dismiss,
  );
  function fire(type: string, target: object = panel, pointerId = 1) {
    listeners.get(type)!({ target, pointerId, isPrimary: true, button: 0 });
  }
  return {
    panel,
    field,
    fire,
    dismiss,
    reset,
    track,
    hitField: () => {
      hit = field;
    },
  };
}

describe("shared modal handling", () => {
  it("clears the local QR sheet on dismiss and ignores a late links response", async () => {
    const data = new Map<
      string,
      {
        textContent: string;
        innerHTML: string;
        checked: boolean;
        hidden: boolean;
        setAttribute: ReturnType<typeof vi.fn>;
        classList: {
          add: ReturnType<typeof vi.fn>;
          remove: ReturnType<typeof vi.fn>;
        };
        value: string;
        id: string;
      }
    >();
    function byId(id: string) {
      if (!data.has(id))
        data.set(id, {
          id,
          textContent: "",
          innerHTML: "",
          checked: false,
          hidden: false,
          setAttribute: vi.fn(),
          value: "",
          classList: { add: vi.fn(), remove: vi.fn() },
        });
      return data.get(id)!;
    }
    const qrCode = vi.fn().mockReturnValue("<svg/>");
    const encode = vi.fn().mockReturnValue("sub://encoded");
    const encodeClash = vi
      .fn()
      .mockReturnValue("clash://install-config?url=encoded");
    const configUrl = "https://vault.example/config/main/demo";
    const api = vi.fn().mockResolvedValue({
      ok: true,
      data: {
        configUrl,
        shadowrocketUrl: "https://vault.example/sr/sub/main/demo",
      },
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    const page = new Function(
      "api",
      "localQr",
      "byId",
      "navigator",
      "cachedProviders",
      "showToast",
      "const loggedIn=true;" +
        workspaceScript.slice(
          workspaceScript.indexOf("function dismissModal("),
          workspaceScript.indexOf("const focusable ="),
        ) +
        workspaceScript.slice(
          workspaceScript.indexOf("let qrSession ="),
          workspaceScript.indexOf("async function refreshDns"),
        ) +
        "return {openShadowrocketQr,dismissModal,copyQrLink,selectQr,renderQr};",
    )(
      api,
      {
        qrSvg: qrCode,
        shadowrocketImportUrl: encode,
        clashImportUrl: encodeClash,
      },
      byId,
      { clipboard: { writeText } },
      [
        {
          slug: "main",
          name: "<主配置>",
          delivery: {
            status: "ready",
            exportedCount: 8,
            providerNodeCount: 9,
            skippedCount: 1,
            skippedReasons: { unsupported_tuic_v4: 1 },
          },
        },
      ],
      vi.fn(),
    );
    const opening = page.openShadowrocketQr("main");
    page.dismissModal(byId("shadowrocket-qr"));
    await opening;
    expect(qrCode).not.toHaveBeenCalled();
    await page.openShadowrocketQr("main");
    expect(api.mock.calls).toEqual([
      ["/api/providers/main/links"],
      ["/api/providers/main/links"],
    ]);
    expect(encode).toHaveBeenCalledWith(
      "https://vault.example/sr/sub/main/demo",
      "<主配置>",
    );
    expect(qrCode).toHaveBeenCalledWith("sub://encoded");
    expect(byId("qr-name").textContent).toBe("<主配置>");
    expect(byId("qr-summary").textContent).toContain("可导出 8 个 · 跳过 1 个");
    expect(byId("qr-summary").textContent).toContain("不支持 TUIC v4");
    await page.copyQrLink();
    expect(writeText).toHaveBeenCalledWith(
      "https://vault.example/sr/sub/main/demo",
    );
    expect(byId("qr-link-option").hidden).toBe(true);
    page.selectQr("clash");
    expect(byId("qr-clash").setAttribute).toHaveBeenLastCalledWith(
      "aria-pressed",
      "true",
    );
    expect(byId("qr-link-option").hidden).toBe(false);
    expect(byId("qr-summary").textContent).toContain("实时 Provider 9");
    expect(encodeClash).toHaveBeenCalledWith(configUrl, "<主配置>");
    expect(qrCode).toHaveBeenLastCalledWith(
      "clash://install-config?url=encoded",
    );
    byId("qr-plain").checked = true;
    page.renderQr();
    expect(qrCode).toHaveBeenLastCalledWith(configUrl);
    await page.copyQrLink();
    expect(writeText).toHaveBeenLastCalledWith(configUrl);
    page.selectQr("sr");
    expect(byId("qr-plain").checked).toBe(false);
    expect(qrCode).toHaveBeenLastCalledWith("sub://encoded");
    expect(api).toHaveBeenCalledTimes(2);
    page.dismissModal(byId("shadowrocket-qr"));
    await page.copyQrLink();
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(byId("qr-name").textContent).toBe("");
    expect(byId("qr-image").textContent).toBe("");
    expect(byId("qr-manual").value).toBe("");
  });
  it("restores sanitized DNS diagnostics and dispatches the selected recovery action once", () => {
    const elements = new Map<
      string,
      {
        id: string;
        dataset: Record<string, string>;
        classList: {
          add: ReturnType<typeof vi.fn>;
          remove: ReturnType<typeof vi.fn>;
        };
        textContent: string;
      }
    >();
    function byId(id: string) {
      if (!elements.has(id))
        elements.set(id, {
          id,
          dataset: {},
          classList: { add: vi.fn(), remove: vi.fn() },
          textContent: "",
        });
      return elements.get(id)!;
    }
    const update = vi.fn(),
      retry = vi.fn();
    const diagnostics = {
      kind: "no_public_ipv4",
      failedDomains: 8,
      totalDomains: 8,
      suspectStaleUpstream: true,
      upstreamUpdatedAt: "2026-11-01T12:00:00Z",
      lastResolvedAt: "2026-11-01T13:00:00Z",
    };
    const page = new Function(
      "byId",
      "cachedProviders",
      "quickUpdate",
      "refreshDns",
      "const loggedIn = true;" +
        workspaceScript.slice(
          workspaceScript.indexOf("function dismissModal("),
          workspaceScript.indexOf("const focusable ="),
        ) +
        workspaceScript.slice(
          workspaceScript.indexOf("function openDnsRecovery("),
          workspaceScript.indexOf("async function refreshDns("),
        ) +
        "return {openDnsRecovery,recoverDns};",
    )(
      byId,
      [{ slug: "jp", name: "日本节点", delivery: { diagnostics } }],
      update,
      retry,
    );
    page.openDnsRecovery("jp");
    expect(byId("dns-name").textContent).toBe("日本节点");
    expect(byId("dns-kind").textContent).toContain("公网 IPv4");
    expect(byId("dns-count").textContent).toBe("8 / 8");
    expect(byId("dns-upstream").textContent).toBe(
      new Date(diagnostics.upstreamUpdatedAt).toLocaleString(),
    );
    expect(byId("dns-last").textContent).toBe(
      new Date(diagnostics.lastResolvedAt).toLocaleString(),
    );
    expect(byId("dns-hint").textContent).toBe(
      "上游配置可能已失效，请重新更新订阅",
    );
    page.recoverDns("retry");
    page.recoverDns("retry");
    expect(retry).toHaveBeenCalledExactlyOnceWith("jp");
    page.openDnsRecovery("jp", {
      kind: "secret.example",
      failedDomains: "secret.example",
      lastResolvedAt: "secret.example",
    });
    expect(
      [...elements.values()].map((el) => el.textContent).join(" "),
    ).not.toContain("secret");
    page.recoverDns("update");
    expect(update).toHaveBeenCalledExactlyOnceWith("jp");
    page.openDnsRecovery("main", diagnostics);
    expect(byId("dns-hint").textContent).toContain("请先检查异常的子订阅");
  });
  it("retains a selection dragged onto or off the backdrop, but accepts a deliberate click", () => {
    const { fire, field, dismiss } = fixture();
    fire("pointerdown", field);
    fire("pointerup");
    fire("click");
    fire("pointerdown");
    fire("pointerup", field);
    fire("click");
    expect(dismiss).not.toHaveBeenCalled();
    fire("pointerdown");
    fire("pointerup");
    fire("click");
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("rejects cancelled gestures, mixed pointers and touch capture over the form", () => {
    const { fire, panel, dismiss, hitField, reset } = fixture();
    fire("pointerdown");
    fire("pointercancel");
    fire("pointerup");
    fire("click");
    fire("pointerdown");
    fire("pointerup", panel, 2);
    fire("click");
    fire("pointerdown");
    fire("pointerup");
    reset();
    fire("click");
    hitField();
    fire("pointerdown");
    fire("pointerup");
    fire("click");
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("only lets a response close the unchanged draft it saved", () => {
    const { track, fire, field, reset } = fixture();
    const initial = track();
    expect(initial()).toBe(true);
    fire("change", field); // blur of text already submitted
    expect(initial()).toBe(true);
    fire("input", field);
    expect(initial()).toBe(false);
    const upload = track();
    fire("change", { matches: () => true });
    expect(upload()).toBe(false);
    const pending = track();
    reset(); // close and reopen the same item
    const newer = track();
    expect(pending()).toBe(false);
    expect(newer()).toBe(true);
  });
});

it("keeps WebDAV fields edited during a pending load or save", async () => {
  const html = getAdminHtml();
  const source = html.slice(
    html.indexOf("const webdavEdits ="),
    html.indexOf("async function testWebDAV"),
  );
  const fields = new Map<
    string,
    { id: string; value: string; classList: { remove: () => void } }
  >();
  function byId(id: string) {
    if (!fields.has(id))
      fields.set(id, { id, value: "", classList: { remove: vi.fn() } });
    return fields.get(id)!;
  }
  let edit: (event: { target: ReturnType<typeof byId> }) => void;
  const document = {
    getElementById: byId,
    querySelector: () => ({
      addEventListener: (_type: string, cb: typeof edit) => {
        edit = cb;
      },
    }),
  };
  const api = vi.fn().mockResolvedValue({
    ok: true,
    data: { url: "https://example.invalid/old", username: "example" },
  });
  const show = vi.fn();
  const { load, save } = new Function(
    "document",
    "byId",
    "api",
    "showStatus",
    "sessionGeneration",
    source + "return {load:loadWebDAVConfig, save:saveWebDAVConfig};",
  )(document, byId, api, show, 1);
  const loading = load();
  const url = byId("webdav-url");
  url.value = "https://example.invalid/new";
  edit!({ target: url });
  await loading;
  expect(url.value).toBe("https://example.invalid/new");
  expect(byId("webdav-username").value).toBe("example");
  const saving = save();
  const password = byId("webdav-password");
  password.value = "new draft";
  edit!({ target: password });
  await saving;
  expect(password.value).toBe("new draft");
  expect(show).not.toHaveBeenCalled();
  await save();
  expect(password.value).toBe("***");
});

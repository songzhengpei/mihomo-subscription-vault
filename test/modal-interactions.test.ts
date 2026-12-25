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

describe("bulk updates", () => {
  function batchPage() {
    const providers = [
      "main",
      "manual",
      "pending",
      "alpha",
      "beta",
      "gamma",
      "delta",
      "epsilon",
      "zeta",
    ].map((slug) => ({
      slug,
      sourceUrl: slug === "manual" ? "" : "https://example.org/" + slug,
      fetchMode: "auto",
    }));
    const pending = new Set(["pending"]);
    const button = { disabled: false };
    const status = { textContent: "" };
    const publish = vi.fn();
    const reconcile = vi.fn();
    const saved = vi.fn();
    const finish = vi.fn((_id, res) => res.outcome);
    const code = workspaceScript.slice(
      workspaceScript.indexOf("async function runUpdate("),
      workspaceScript.indexOf("function saveEdit("),
    );
    const page: { updateAll(): Promise<void>; logout(): void } = new Function(
      "byId",
      "cachedProviders",
      "pending",
      "publishSubscription",
      "finishUpdate",
      "loadProviders",
      "upsertProviderLocal",
      "let loggedIn=true,sessionGeneration=0,providersLoaded=true,currentTab='list';" +
        "const USER_AGENT_OPTIONS=['ua'],setRowBusy=()=>{},startUpdate=slug=>slug,invalidateSecondaryViews=()=>{};" +
        code +
        "return {updateAll, logout(){sessionGeneration++; pending.clear(); updatingAll=false;}};",
    )(
      (id: string) =>
        id === "update-all"
          ? button
          : id === "update-all-status"
            ? status
            : null,
      providers,
      pending,
      publish,
      finish,
      reconcile,
      saved,
    );
    return {
      ...page,
      providers,
      pending,
      button,
      status,
      publish,
      finish,
      reconcile,
      saved,
    };
  }

  it("runs two at a time, rechecks queued sources, summarizes results and reconciles once", async () => {
    const page = batchPage();
    const success = { ok: true, data: {}, outcome: "success" };
    let resume!: (value: unknown) => void;
    page.publish
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resume = resolve;
        }),
      )
      .mockResolvedValueOnce({ ok: false, outcome: "failure" })
      .mockResolvedValueOnce({ ...success, outcome: "partial" })
      .mockResolvedValue(success);
    const work = page.updateAll();
    expect(page.button.disabled).toBe(true);
    expect(page.status.textContent).toContain("0 / 6");
    expect(page.publish.mock.calls.map(([, slug]) => slug)).toEqual([
      "alpha",
      "beta",
    ]);
    page.pending.add("gamma");
    page.providers.find((p) => p.slug === "delta")!.sourceUrl = "";
    page.providers.find((p) => p.slug === "epsilon")!.sourceUrl =
      "https://example.org/changed";
    await page.updateAll();
    resume(success);
    await work;
    expect(page.publish.mock.calls.map(([, slug]) => slug)).toEqual([
      "alpha",
      "beta",
      "epsilon",
      "zeta",
    ]);
    expect(page.publish.mock.calls[2]![3]).toBe("https://example.org/changed");
    expect(page.finish).toHaveBeenCalledTimes(4);
    expect(page.reconcile).toHaveBeenCalledOnce();
    expect(page.status.textContent).toContain(
      "成功 2 · 部分成功 1 · 失败 1 · 跳过 5",
    );
    expect(page.pending).toEqual(new Set(["pending", "gamma"]));
    expect(page.button.disabled).toBe(false);
  });

  it("stops at logout and never writes into a new session", async () => {
    const page = batchPage();
    page.publish.mockResolvedValue({ ok: true, data: {}, outcome: "success" });
    const work = page.updateAll();
    page.logout();
    page.status.textContent = "new session";
    await work;
    expect(page.status.textContent).toBe("new session");
    expect(page.publish).toHaveBeenCalledTimes(2);
    expect(page.finish).not.toHaveBeenCalled();
    expect(page.reconcile).not.toHaveBeenCalled();
    expect(page.saved).not.toHaveBeenCalled();
  });

  it("does not start the queue when no online sources are eligible", async () => {
    const page = batchPage();
    page.providers.splice(3);
    await page.updateAll();
    expect(page.publish).not.toHaveBeenCalled();
    expect(page.status.textContent).toContain("没有可更新的在线订阅");
    expect(page.button.disabled).toBe(false);
  });
});

describe("shared modal handling", () => {
  it("submits edit dialogs on Enter while leaving cancel and close inert", () => {
    const html = getAdminHtml();
    for (const [modal, handler] of [
      ["edit-modal", "saveEdit"],
      ["llm-modal", "saveLlmEdit"],
    ]) {
      const form = html.split('id="' + modal + '"')[1]!.split("</form>")[0]!;
      expect(form).toContain("<form ");
      expect(form).toContain(
        'onsubmit="event.preventDefault();' + handler + '()"',
      );
      expect(form.match(/type="submit"/g)).toHaveLength(1);
      expect(form.match(/type="button"/g)).toHaveLength(2);
    }
    expect(html).toContain(
      'id="llm-api-key" type="password" minlength="8" maxlength="512"',
    );
  });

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
    expect(byId("qr-summary").textContent).toContain("SlClash 2.3.0");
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

function backupPage() {
  const html = getAdminHtml();
  const source = html.slice(
    html.indexOf("function downloadBlob("),
    html.indexOf("let llmKeys ="),
  );
  const field = (id: string) => ({
    id,
    value: "",
    defaultValue: "/clash-verge-rev-backup",
    disabled: false,
    innerHTML: "",
    files: [] as { name: string; size: number }[],
    classList: { remove: vi.fn(), add: vi.fn() },
  });
  const fields = new Map<string, ReturnType<typeof field>>();
  function byId(id: string) {
    if (!fields.has(id)) fields.set(id, field(id));
    return fields.get(id)!;
  }
  let edit: (event: { target: ReturnType<typeof byId> }) => void;
  const click = vi.fn();
  const document = {
    getElementById: byId,
    createElement: () => ({ click }),
    querySelectorAll: () => [
      byId("webdav"),
      byId("export"),
      byId("import-button"),
    ],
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
  const loadProviders = vi.fn(),
    authenticatedFetch = vi.fn(),
    timer = vi.fn();
  const url = {
    createObjectURL: vi.fn(() => "blob:temporary"),
    revokeObjectURL: vi.fn(),
  };
  const page = new Function(
    "document",
    "byId",
    "api",
    "showStatus",
    "sessionGeneration",
    "ask",
    "loadProviders",
    "invalidateSecondaryViews",
    "authenticatedFetch",
    "URL",
    "setTimeout",
    source +
      "return {test:testWebDAV,list:pullWebDAV,load:loadWebDAVConfig, save:saveWebDAVConfig, push:pushWebDAV, pull:doPullWebDAV, upload:doUnifiedImport, download:doUnifiedExport, reset(){sessionGeneration++;setBackupBusy(false);}};",
  )(
    document,
    byId,
    api,
    show,
    1,
    () => true,
    loadProviders,
    vi.fn(),
    authenticatedFetch,
    url,
    timer,
  );
  return {
    ...page,
    api,
    show,
    byId,
    edit: edit!,
    loadProviders,
    authenticatedFetch,
    click,
    timer,
    url,
  };
}

it("keeps WebDAV fields edited during a pending load or save", async () => {
  const { load, save, byId, show, edit } = backupPage();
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

it("blocks duplicate backup actions and ignores late results and unlocks from a previous login", async () => {
  const page = backupPage();
  let finish!: (result: unknown) => void;
  page.api.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const push = page.push();
  await Promise.resolve();
  expect(page.byId("webdav").disabled).toBe(true);
  await page.push();
  expect(page.api).toHaveBeenCalledTimes(1);
  page.reset();
  expect(page.byId("webdav").disabled).toBe(false);
  let complete!: (result: unknown) => void;
  page.authenticatedFetch.mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  const download = page.download();
  page.show.mockClear();
  finish({ ok: true });
  await push;
  expect(page.byId("export").disabled).toBe(true);
  expect(page.show).not.toHaveBeenCalled();
  page.reset();
  complete(new Response("zip"));
  await download;
  expect(page.click).not.toHaveBeenCalled();
  await page.download();
  expect(page.byId("export").disabled).toBe(false);
});

it("delays download URL reclamation for 30 seconds", async () => {
  const page = backupPage();
  page.authenticatedFetch.mockResolvedValueOnce(new Response("zip"));
  await page.download();
  expect(page.click).toHaveBeenCalledOnce();
  expect(page.timer).toHaveBeenCalledWith(expect.any(Function), 30000);
  expect(page.url.revokeObjectURL).not.toHaveBeenCalled();
  page.timer.mock.calls[0]![0]();
  expect(page.url.revokeObjectURL).toHaveBeenCalledWith("blob:temporary");
});

it("reconciles partially committed local and WebDAV imports, even when only dependencies were committed", async () => {
  const page = backupPage();
  const conflict = {
    ok: false,
    error: { code: "IMPORT_CONFLICT" },
    data: { committedProviders: [], committedDependencies: [{ slug: "a" }] },
  };
  page.api.mockResolvedValueOnce(conflict);
  await page.pull("worker.zip");
  expect(page.show).toHaveBeenLastCalledWith(
    page.byId("webdav-status"),
    false,
    expect.stringContaining("已提交 0 个订阅和 1 个依赖"),
  );
  page.byId("import-file").files.push({ name: "local.zip", size: 5 });
  page.authenticatedFetch.mockResolvedValueOnce(
    Response.json(
      { ...conflict, data: { committedProviders: [{ slug: "example" }] } },
      { status: 409 },
    ),
  );
  await page.upload();
  expect(page.byId("import-status").innerHTML).toContain("已提交 1 个订阅");
  expect(page.byId("import-status").innerHTML).toContain("<li>example</li>");
  expect(page.loadProviders).toHaveBeenCalledTimes(2);
  expect(page.byId("import-button").disabled).toBe(false);
});

it("disables deletion while pending and ignores a response after logout", async () => {
  const html = getAdminHtml();
  const source = html.slice(
    html.indexOf("async function removeLlmKey("),
    html.indexOf("bindImportDrop();"),
  );
  const remove = vi.fn(),
    notify = vi.fn(),
    api = vi.fn().mockResolvedValue({ ok: true });
  const page = new Function(
    "api",
    "ask",
    "removeLlmKeyLocal",
    "setLlmStatus",
    "let sessionGeneration=1;" +
      source +
      "return {removeLlmKey,logout(){sessionGeneration++}};",
  )(api, () => true, remove, notify);
  const button = { disabled: false };
  const pending = page.removeLlmKey("key", button);
  await Promise.resolve();
  expect(button.disabled).toBe(true);
  page.logout();
  await pending;
  expect(remove).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});

it("does not open the form, insert a row or post when the key store is unavailable", async () => {
  const html = getAdminHtml();
  const source = html.slice(
    html.indexOf("let llmKeys ="),
    html.indexOf("async function saveLlmEdit"),
  );
  const submit = { disabled: false },
    trigger = { disabled: false };
  const button = { querySelector: () => submit, addEventListener: vi.fn() };
  const byId = (id: string) => (id === "llm-add-trigger" ? trigger : button);
  const api = vi
    .fn()
    .mockResolvedValue({ ok: true, data: { keys: [], storeAvailable: false } });
  const insert = vi.fn(),
    showStatus = vi.fn();
  const page = new Function(
    "api",
    "document",
    "byId",
    "showStatus",
    "insert",
    "icon",
    "let sessionGeneration=1;" +
      source +
      "upsertLlmKeyLocal=insert; return {loadLlmKeys,openLlmAdd,saveLlmKey};",
  )(api, { getElementById: byId }, byId, showStatus, insert, () => "");
  await page.loadLlmKeys();
  expect(showStatus).toHaveBeenCalledWith(
    button,
    false,
    expect.stringContaining("INSTANCE_SECRET"),
  );
  expect(trigger.disabled).toBe(true);
  expect(submit.disabled).toBe(true);
  page.openLlmAdd();
  await page.saveLlmKey();
  expect(insert).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledExactlyOnceWith("/api/llm/keys");
});

it("blocks WebDAV actions on unsaved changes until the latest edit is saved", async () => {
  const page = backupPage();
  await page.load();
  const url = page.byId("webdav-url");
  url.value = "https://example.invalid/new";
  page.edit({ target: url });
  page.api.mockClear();
  await page.test();
  await page.list();
  await page.pull("old.zip");
  await page.push();
  expect(page.api).not.toHaveBeenCalled();
  expect(page.show).toHaveBeenCalledTimes(4);
  const saving = page.save();
  url.value = "https://example.invalid/another";
  page.edit({ target: url });
  await saving;
  await page.push();
  expect(page.api).toHaveBeenCalledTimes(1);
  await page.save();
  await page.push();
  expect(page.api).toHaveBeenLastCalledWith("/api/webdav/push", {
    method: "POST",
  });
});

it("offers removed history even with an empty subscription list", async () => {
  const html = getAdminHtml();
  const render = vi.fn();
  const get = () => ({ value: "" });
  const api = vi.fn().mockResolvedValue({
    ok: true,
    data: [{ slug: "flower", versions: [{ versionId: "v1" }] }],
  });
  const load = new Function(
    "api",
    "byId",
    "document",
    "renderHistory",
    "let historyLoaded=false,loggedIn=true,historyRequest=0,providersLoaded=true,historyFilterSlug='',cachedProviders=[],cachedHistoryEntries=[];" +
      html.slice(
        html.indexOf("async function loadHistory("),
        html.indexOf("async function showMeta("),
      ) +
      ";return loadHistory",
  )(api, get, { getElementById: get }, render);
  await load();
  expect(render).toHaveBeenCalledWith(
    [
      expect.objectContaining({
        slug: "flower",
        removed: true,
        version: { versionId: "v1" },
      }),
    ],
    "",
  );
});

it("warns for committed local and WebDAV imports with unusable delivery", async () => {
  const page = backupPage();
  const result = {
    ok: true,
    data: {
      providers: [{ slug: "demo" }],
      failedDelivery: ["main", "demo"],
      mainConfigFailed: true,
    },
  };
  page.api.mockResolvedValueOnce(result);
  await page.pull("backup.zip");
  expect(page.show).toHaveBeenLastCalledWith(
    page.byId("webdav-status"),
    false,
    expect.stringContaining("分发重建失败（main、demo），主配置未同步"),
  );
  page.byId("import-file").files.push({ name: "local.zip", size: 5 });
  page.authenticatedFetch.mockResolvedValueOnce(Response.json(result));
  await page.upload();
  expect(page.byId("import-status").innerHTML).toContain(
    "分发重建失败（main、demo），主配置未同步",
  );
  expect(page.loadProviders).toHaveBeenCalledTimes(2);
});

it("allows WebDAV actions after reverting a field, without retaining plaintext passwords", async () => {
  const page = backupPage();
  await page.load();
  const url = page.byId("webdav-url"),
    old = url.value;
  url.value = "https://example.invalid/new";
  page.edit({ target: url });
  url.value = old;
  page.edit({ target: url });
  await page.push();
  expect(page.api).toHaveBeenLastCalledWith("/api/webdav/push", {
    method: "POST",
  });
  const password = page.byId("webdav-password");
  page.api.mockClear();
  password.value = "changed";
  page.edit({ target: password });
  await page.push();
  expect(page.api).not.toHaveBeenCalled();
  password.value = "***";
  page.edit({ target: password });
  await page.push();
  expect(page.api).toHaveBeenCalledOnce();
});

it("keeps committed batch settings across stale list responses and partial saves", async () => {
  const html = getAdminHtml();
  let release!: () => void;
  const api = vi.fn(
    () =>
      new Promise((resolve) => {
        release = () =>
          resolve({
            ok: true,
            data: [{ slug: "imm", sourceRevision: "stale" }],
          });
      }),
  );
  const publish = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      data: {
        settingsSaved: true,
        versionId: "v2",
        sourceRevision: "new",
        fetchMode: "relay",
        dnsMode: "required",
      },
    })
    .mockResolvedValue({
      ok: true,
      data: {
        settingsSaved: false,
        versionId: "v3",
        sourceRevision: "bad",
        fetchMode: "auto",
        dnsMode: "off",
      },
    });
  const page = new Function(
    "api",
    "publishSubscription",
    `
 let providersRequest=0,sessionGeneration=0,loggedIn=true,providersLoaded=true,currentTab='list',cachedProviders=[{slug:"imm",name:"imm",sourceUrl:"https://example.invalid",sourceRevision:"old",fetchMode:"relay"}];
 const pending=new Set(),USER_AGENT_OPTIONS=['ua'],document={getElementById:()=>({})},byId=()=>null,renderProviders=p=>cachedProviders=p,setRowBusy=()=>{},startUpdate=()=>1,finishUpdate=()=>"success",invalidateSecondaryViews=()=>{};
 ${html.slice(html.indexOf("function upsertProviderLocal("), html.indexOf("// --- Edit subscription"))}
 ${workspaceScript.slice(workspaceScript.indexOf("async function runUpdate("), workspaceScript.indexOf("function saveEdit("))}
 return {loadProviders,quickUpdate,row:()=>cachedProviders[0]};
 `,
  )(api, publish);
  const stale = page.loadProviders();
  await page.quickUpdate("imm", true);
  release();
  await stale;
  await page.quickUpdate("imm", true);
  expect(publish.mock.calls[1]![7]).toEqual({
    version: "v2",
    mode: "relay",
    revision: "new",
  });
  expect(page.row()).toMatchObject({
    latestVersion: { versionId: "v3" },
    sourceRevision: "new",
    fetchMode: "relay",
    dnsMode: "required",
  });
});

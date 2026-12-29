import { describe, expect, it, vi } from "vitest";
import { getAdminHtml } from "../src/ui/admin-html.ts";
import { getLoginHtml } from "../src/ui/login.ts";
import { workspaceScript } from "../src/ui/workspace-client.ts";
import { sortingScript } from "../src/ui/sorting.ts";

describe("admin unified import UI", () => {
  it("applies a saved palette before painting and tolerates blocked storage", () => {
    const doc = { documentElement: { dataset: { theme: "" } } };
    const root = doc.documentElement.dataset;
    const storage = { getItem: vi.fn(), setItem: vi.fn() };
    for (const html of [getAdminHtml(), getLoginHtml()]) {
      const head = html.split("</head>")[0]!;
      const script = head
        .split("<style>")[0]!
        .match(/<script data-theme-init>(.*?)<\/script>/)![1]!;
      const init = new Function("document", "localStorage", script);
      root.theme = "";
      storage.getItem.mockReturnValueOnce("unexpected");
      init(doc, storage);
      expect(root.theme).toBe("");
      storage.getItem.mockReturnValueOnce("dark");
      init(doc, storage);
      expect(root.theme).toBe("dark");
      storage.getItem.mockImplementationOnce(() => {
        throw Error("denied");
      });
      expect(() => init(doc, storage)).not.toThrow();
    }
    const swap = new Function(
      "document",
      "localStorage",
      workspaceScript.slice(
        workspaceScript.indexOf("function swapTheme()"),
        workspaceScript.indexOf("let searching"),
      ) + "swapTheme();",
    );
    swap(doc, storage);
    expect(root.theme).toBe("light");
    expect(storage.setItem).toHaveBeenCalledWith("msv-theme", "light");
    storage.setItem.mockImplementationOnce(() => {
      throw Error("denied");
    });
    swap(doc, storage);
    expect(root.theme).toBe("dark");
  });

  it("emits syntactically valid inline JavaScript", () => {
    const html = getAdminHtml();
    const start = html.indexOf("<script>") + "<script>".length;
    const end = html.indexOf("</script>", start);
    const script = html.slice(start, end);

    expect(start).toBeGreaterThan("<script>".length - 1);
    expect(end).toBeGreaterThan(start);
    expect(() => new Function(script)).not.toThrow();
  });

  it("renders one ZIP upload entry using the sealed import contract", () => {
    const html = getAdminHtml();

    expect(html).toContain('id="import-file"');
    expect(html).toContain('accept=".zip,application/zip"');
    expect(html).toContain("authenticatedFetch('/api/unified-import'");
    expect(html).toContain("'Content-Type': 'application/zip'");
    expect(html).toContain("body: file");
    expect(html).toContain("所选 ZIP 超过 20 MiB 限制");
    expect(html).toContain("credentials: 'same-origin'");
    expect(html).not.toContain("Authorization");
    expect(html).not.toContain("sessionStorage");
    expect(html).not.toContain("multipart/form-data");
  });

  it("requires confirmation and renders success, errors, and partial commits", () => {
    const html = getAdminHtml();

    expect(html).toContain("ask('导入订阅备份','确认导入“'");
    expect(html).toContain("result.data?.providers");
    expect(html).toContain("data?.committedProviders");
    expect(html).toContain("data?.committedDependencies");
    expect(html).toContain("导入遇到并发冲突，已提交");
    expect(html).not.toMatch(/showImportResult\([^\n]+, ''\);/);
    expect(html).toContain("服务器响应格式无效");
  });

  it("keeps the token out of URLs and visible import output", () => {
    const html = getAdminHtml();
    const importBlock = html.slice(
      html.indexOf("async function doUnifiedImport"),
    );

    expect(importBlock).not.toContain("?token=");
    expect(importBlock).not.toContain("URLSearchParams");
    expect(importBlock).not.toContain("TOKEN + '/api");
    expect(importBlock).not.toContain("JSON.stringify(TOKEN)");
  });

  it("exposes unified export and WebDAV sync without the obsolete R2 export", () => {
    const html = getAdminHtml();

    expect(html).toContain("下载订阅 ZIP");
    expect(html).toContain("/api/unified-export");
    expect(html).toContain("WebDAV 同步");
    expect(html).toContain("/api/webdav/push");
    expect(html).toContain("上传一个以时间戳命名的新 ZIP 备份");
    expect(html).toContain(
      "byId('webdav-remote-path').value=byId('webdav-remote-path').defaultValue",
    );
    expect(html).not.toMatch(/远端同名文件|mihomo-vault\/通用-backup-v1/);
    expect(html).not.toContain("/api/export");
  });

  it("does not expose obsolete manual main config management", () => {
    const html = getAdminHtml();

    expect(html).not.toContain('data-tab="main-config"');
    expect(html).not.toContain('id="main-config-yaml"');
    expect(html).not.toContain("无需维护主配置");
  });

  it("connects each navigation control to a unique panel and uses the same navigation on narrow screens", () => {
    const html = getAdminHtml().split("<script>")[0]!;
    const ids = Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const tabs = Array.from(html.matchAll(/data-tab="(\w+)"/g), (m) => m[1]);
    expect(tabs).toEqual(["list", "llm", "backup", "activity"]);
    expect(ids).toContain("tab-history");
    expect(html).toContain('aria-label="统一订阅中心，返回订阅列表"');
    expect(html).toContain('<link rel="icon" href="/favicon.svg"');
    expect(html.match(/class="brand-mark"/g)).toHaveLength(2);
    expect(html).not.toContain("保管库");
    expect(html).not.toContain("使用指南");
    for (const tab of tabs) expect(ids).toContain("tab-" + tab);
    for (const match of html.matchAll(
      /\s(?:for|aria-controls|aria-labelledby|aria-describedby)="([^"]+)"/g,
    )) {
      for (const ref of match[1]!.split(" "))
        expect(ids.includes(ref), ref).toBe(true);
    }
  });

  it("keeps uploads, cloud sync, and historical rollbacks separate", () => {
    const html = getAdminHtml();
    const local = html.slice(
      html.indexOf("async function doUnifiedImport"),
      html.indexOf("const ESC_MAP"),
    );
    expect(local).toContain("导入订阅备份");
    expect(local).toContain("'确认导入'");
    expect(local).not.toContain("恢复版本");
    expect(html).toContain(
      "ask(restoreRemoved?'恢复已移除订阅':'恢复历史版本'",
    );
    expect(html).toContain("ask('推送到 WebDAV'");
    expect(html).toContain("renderVersionDetails(entry)");
  });

  it("updates provider views without replacing them with a loading screen", () => {
    const html = getAdminHtml();

    expect(html).toContain("queueMicrotask(openWorkspace)");
    expect(html).toContain("renderProviders(cachedProviders.filter");
    expect(html).toContain("loadProviders({ silent: true })");
    expect(html).toContain("name === 'list' && !providersLoaded");
    expect(html).toContain("name === 'history' && !historyLoaded");
    expect(html).toContain("name === 'backup' && !webdavLoaded");
  });

  it("keeps refreshed source data without rebuilding unchanged subscription rows", () => {
    const render = vi.fn();
    const code = workspaceScript.slice(
      workspaceScript.indexOf("let renderedDay"),
      workspaceScript.indexOf("function localDate"),
    );
    const page = new Function(
      "renderSubscriptionRows",
      "populateSlugDropdowns",
      "let cachedProviders = [];" +
        code +
        ";return {renderProviders, current:()=>cachedProviders}",
    )(render, vi.fn());
    const provider = {
      slug: "main",
      name: "主订阅",
      nodeCount: 42,
      sourceUrl: "https://example.com/old",
      latestVersion: { updatedAt: "2026-12-01T00:00:00Z" },
    };
    page.renderProviders([provider]);
    const refreshed = { ...provider, sourceUrl: "https://example.com/new" };
    page.renderProviders([refreshed]);
    expect(render).toHaveBeenCalledOnce();
    expect(page.current()[0]).toBe(refreshed);
    const delivery = {
      status: "ready",
      providerNodeCount: 43,
      exportedCount: 40,
      skippedCount: 3,
      updatedAt: "2026-12-02T00:00:00Z",
    };
    page.renderProviders([{ ...refreshed, delivery }]);
    page.renderProviders([{ ...refreshed, delivery: { ...delivery } }]);
    expect(render).toHaveBeenCalledTimes(2);
    page.renderProviders([
      { ...refreshed, delivery: { ...delivery, status: "failed" } },
    ]);
    expect(render).toHaveBeenCalledTimes(3);

    page.renderProviders([{ ...refreshed, sourceUrl: "" }]);
    page.renderProviders([{ ...refreshed, sourceUrl: "", nodeCount: 43 }]);
    page.renderProviders([refreshed, { ...provider, slug: "secondary" }]);
    page.renderProviders([...page.current()].reverse());
    page.renderProviders([]);
    expect(render).toHaveBeenCalledTimes(8);
  });

  it("uses username and password with a short server-side session", () => {
    const html = getAdminHtml();

    expect(html).toContain('autocomplete="username"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain("/api/auth/login");
    expect(html).not.toContain("/api/auth/session");
    expect(html).toContain("/api/auth/logout");
    expect(html).toContain("显示密码");
    expect(html).toContain("统一订阅中心</span></h1>");
    expect(html).toContain("<title>统一订阅中心</title>");
    expect(getLoginHtml()).toContain("<title>登录 · 统一订阅中心</title>");
    expect(html).toContain('<h2 id="auth-title">账号登录</h2>');
    expect(html).toContain('id="auth-form" aria-labelledby="auth-title"');
    expect(html).toContain('placeholder="请输入用户名"');
    expect(html).toContain('placeholder="请输入密码"');
    expect(html).not.toContain("登录状态最长保留");
    expect(html).not.toContain("使用提醒");
    expect(html).not.toContain("使用管理员账号登录");
    expect(html).not.toContain("activity-foot");
    expect(html).not.toContain("ADMIN_TOKEN");
    expect(html).not.toContain("admin_token");
  });

  it("keeps routine hints and list footers out of the console", () => {
    const html = getAdminHtml();
    expect(html).not.toMatch(
      /保存后不|固定标识用在|刷新列表|刷新历史版本|match-count|llm-count|activity-total|sync-hint|lib-note/,
    );
    expect(html).toContain('id="llm-add-slug" required maxlength="63"');
    expect(html).toContain('id="update-slug"');
    expect(html).toContain("固定标识只能用");
  });

  it("shows the slug once in its own column without a source filter", () => {
    expect(workspaceScript).toContain(
      "<th>订阅名称</th><th>固定标识</th><th>节点数</th>",
    );
    expect(workspaceScript).toMatch(
      /class="slug-cell"[^>]*>'\s*\+\s*slug\s*\+/,
    );
    const list = workspaceScript.slice(
      workspaceScript.indexOf("function renderSubscriptionRows()"),
      workspaceScript.indexOf("let trigger = null,"),
    );
    expect(list).not.toContain("</b><small>");
    expect(workspaceScript).not.toContain("mode-cell");
    expect(workspaceScript).not.toContain("sub-filter");
  });

  it("supports ordered subscriptions and the final copy wording", () => {
    const html = getAdminHtml();

    expect(html).toContain("拖动排序");
    expect(html).toContain("/api/providers/order");
    expect(html).toContain("复制链接或下载配置");
    expect(html).not.toContain("完整配置 · 适用于 Mihomo");
    expect(html).toContain("Shadowrocket · 小火箭");
    expect(html).not.toContain("节点订阅试用 · 不含规则、DNS 和 hosts");
    expect(html).toContain("res.data?.shadowrocketUrl");
    expect(html).toContain("res.data?.providerUrl");
    expect(html).toContain("res.data?.configUrl");
    expect(html).toContain("<span>订阅链接</span>");
    expect(html).not.toContain("<span>Clash / 小火箭</span>");
    expect(html).toContain("['provider', 'copy', 'Provider 节点链接']");
    expect(html).toContain("顺序已保存");
    expect(html).toContain("touchstart");
    expect(html).toContain(
      "document.addEventListener('touchmove', onProviderTouchMove, { passive: false })",
    );
    expect(html).toContain("'touchend', onProviderTouchEnd");
    expect(html).toContain("document.addEventListener('drop'");
    expect(html).toContain("window.matchMedia('(any-pointer: fine)').matches");
    // Touch reordering is armed by a long press on the row itself, so a plain
    // swipe still scrolls; the desktop drag handle stays as the visible grip.
    expect(html).toContain("TOUCH_HOLD_MS");
    expect(html).toContain('class="grip"');
    expect(sortingScript).not.toContain("elementFromPoint");
    expect(html).toContain('class="register"');
  });

  it("groups QR import with links, and DNS refresh with history and removal", () => {
    const html = getAdminHtml();
    for (const key of ["copy", "update", "edit", "more"])
      expect(html).toContain('data-sub="' + key + '"');
    expect(html).not.toContain('data-sub="links"');
    expect(html).not.toContain('class="copy-for"');
    const rowHandler = workspaceScript.slice(
      workspaceScript.indexOf(
        "byId('providers-list').addEventListener('click'",
      ),
      workspaceScript.indexOf("subMenu.addEventListener('click'"),
    );
    expect(rowHandler).toContain(
      "openMenu(btn, slug, btn.dataset.sub === 'copy')",
    );
    expect(rowHandler).not.toMatch(/exportLink|clipboard|copyConfigLink/);
    const options = workspaceScript.slice(
      workspaceScript.indexOf("const provider ="),
      workspaceScript.indexOf("subMenu.innerHTML = options"),
    );
    const menu = new Function(
      "links",
      "pending",
      "slug",
      "cachedProviders",
      options + ";return options.map(item => item[0]);",
    );
    expect(menu(true, new Set(), "main", [])).toEqual([
      "copy",
      "shadowrocket",
      "provider",
      "shadowrocket-qr",
      "download",
    ]);
    expect(menu(false, new Set(), "main", [{ slug: "main" }])).toEqual([
      "history",
      "delete",
    ]);
    expect(
      menu(false, new Set(), "flower", [{ slug: "flower", dnsMode: "off" }]),
    ).toEqual(["history", "delete"]);
    expect(menu(false, new Set(), "imm", [{ slug: "imm" }])).toEqual([
      "history",
      "refresh-dns",
      "delete",
    ]);
    expect(
      menu(false, new Set(["imm"]), "imm", [
        { slug: "imm", dnsMode: "required" },
      ]),
    ).toEqual(["history", "refresh-dns"]);
    expect(
      menu(false, new Set(), "imm", [{ slug: "imm", dnsMode: "off" }]),
    ).toEqual(["history", "delete"]);
    expect(
      menu(false, new Set(), "jp", [{ slug: "jp", dnsMode: "required" }]),
    ).toEqual(["history", "refresh-dns", "delete"]);
    const menuItems = workspaceScript.slice(
      workspaceScript.indexOf("subMenu.innerHTML = options"),
      workspaceScript.indexOf("subMenu.classList.toggle"),
    );
    expect(menuItems).not.toContain("<small>");
    expect(menuItems).toContain("key === 'delete' ? '<hr>' : ''");
    expect(menuItems).toContain(
      "key === 'refresh-dns' && pending.has(slug) ? 'disabled '",
    );
    expect(html).toContain("扫码导入");
    expect(html).toContain("Clash / Mihomo");
    expect(html).toContain("纯链接二维码");
    expect(html).toContain("刷新解析 IP");
    expect(html).toContain("下载完整配置");
    expect(html).toContain("手动复制链接");
    expect(html).not.toContain("上移一位");
    expect(html).not.toContain("下移一位");
    expect(html).toContain('id="find-value"');
    expect(html).not.toContain('id="sub-filter"');
  });

  it("keeps healthy counts bare and renders at most one compact delivery badge", () => {
    const cell = new Function(
      "esc",
      workspaceScript.slice(
        workspaceScript.indexOf("function nodeCell("),
        workspaceScript.indexOf("function renderSubscriptionRows("),
      ) + "return nodeCell;",
    )(String);
    const healthy = {
      status: "ready",
      skippedCount: 0,
      providerNodeCount: 194,
      exportedCount: 194,
    };
    const render = (delivery = {}) =>
      cell({ nodeCount: 194, delivery: { ...healthy, ...delivery } });
    expect(render()).toContain(
      'title="版本节点 194 · 就绪 · 实时 194 · SR 194 · 跳过 0"',
    );
    expect(render()).toContain(">194<");
    expect(render()).not.toMatch(/class="delivery"|<br>/);
    expect(render({ status: "failed", code: "MISSING_DEPENDENCY" })).toContain(
      "缺少关联订阅",
    );
    expect(render({ status: "failed" })).toContain("分发生成失败");
    expect(
      render({ status: "failed", diagnostics: { kind: "timeout" } }),
    ).toContain('data-sub="recovery" aria-haspopup="dialog">解析异常</button>');
    expect(render({ status: "empty", skippedCount: 194 })).toContain(
      ">无可导出节点</span>",
    );
    expect(render({ skippedCount: 2, exportedCount: 192 })).toContain(
      ">SR 192</span>",
    );
    expect(render({ providerNodeCount: 201, exportedCount: 201 })).toContain(
      ">SR 201</span>",
    );
    expect(render({ providerNodeCount: 201 })).toContain(">201<");
    expect(render({ providerNodeCount: 0 })).toContain(">0<");
    expect(render({ providerNodeCount: null })).toContain(">194<");
    expect(cell({ nodeCount: 0, delivery: healthy })).toContain(">194<");
  });

  it("copies the selected feed and downloads the original full configuration", async () => {
    const html = getAdminHtml();
    const block =
      html.slice(
        html.indexOf("function downloadBlob("),
        html.indexOf("async function downloadVersion("),
      ) +
      workspaceScript.slice(
        workspaceScript.indexOf("async function exportLink"),
        workspaceScript.indexOf("async function runUpdate"),
      );
    const configUrl = "https://example.invalid/config/main/demo";
    const providerUrl = "https://example.invalid/provider/main/demo";
    const shadowrocketUrl = "https://example.invalid/sr/sub/main/demo";
    const api = vi.fn().mockResolvedValue({
      ok: true,
      data: { configUrl, providerUrl, shadowrocketUrl },
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    const fetch = vi.fn().mockResolvedValue(new Response("proxies: []"));
    const anchor = { click: vi.fn(), download: "", href: "" };
    const send = new Function(
      "api",
      "navigator",
      "document",
      "fetch",
      "showToast",
      "ClipboardItem",
      "URL",
      "setTimeout",
      "const loggedIn=true,sessionGeneration=0,sessionRequests=new AbortController();" +
        block +
        ";return exportLink",
    )(
      api,
      { clipboard: { writeText } },
      { createElement: () => anchor },
      fetch,
      vi.fn(),
      undefined,
      { createObjectURL: () => "blob:test" },
      vi.fn(),
    );
    for (const action of ["copy", "provider", "shadowrocket", "download"])
      await send("main", action);
    expect(writeText.mock.calls).toEqual([
      [configUrl],
      [providerUrl],
      [shadowrocketUrl],
    ]);
    expect(fetch).toHaveBeenCalledWith(
      "/config/main/demo",
      expect.objectContaining({ redirect: "error" }),
    );
    expect(anchor.download).toBe("main.yaml");
    expect(anchor.click).toHaveBeenCalledOnce();
  });

  it("starts the Shadowrocket ClipboardItem write while the links request is pending", async () => {
    const block = workspaceScript.slice(
      workspaceScript.indexOf("async function exportLink"),
      workspaceScript.indexOf("function setRowBusy"),
    );
    const link = "https://example.invalid/sr/sub/main/demo";
    const write = vi.fn();
    class ClipboardItem {
      constructor(public data: Record<string, Promise<Blob>>) {}
    }
    let respond!: (value: unknown) => void;
    const pending = new Promise((resolve) => (respond = resolve));
    const send = new Function(
      "api",
      "navigator",
      "ClipboardItem",
      "showToast",
      "const loggedIn=true,sessionGeneration=0;" + block + "return exportLink;",
    )(() => pending, { clipboard: { write } }, ClipboardItem, vi.fn());
    const result = send("main", "shadowrocket");
    expect(write).toHaveBeenCalledOnce();
    respond({ ok: true, data: { shadowrocketUrl: link } });
    await result;
    const body = await write.mock.calls[0]![0][0].data["text/plain"];
    expect(await body.text()).toBe(link);
  });

  it.each(["ok", "partial", "failed"])(
    "serializes DNS refresh per row and reconciles when outcome=%s",
    async (outcome) => {
      const block = workspaceScript.slice(
        workspaceScript.indexOf("async function refreshDns"),
        workspaceScript.indexOf("async function exportLink"),
      );
      const diagnostics = { kind: "timeout", failedDomains: 2 };
      const api = vi.fn().mockResolvedValue({
        ok: outcome !== "failed",
        data: { outcome, diagnostics },
      });
      const recover = vi.fn();
      const busy = vi.fn(),
        toast = vi.fn(),
        load = vi.fn();
      const refresh = new Function(
        "api",
        "setRowBusy",
        "showToast",
        "loadProviders",
        "openDnsRecovery",
        "document",
        "byId",
        "const loggedIn=true,sessionGeneration=0,pending=new Set();" +
          block +
          "return refreshDns;",
      )(api, busy, toast, load, recover, { querySelector: () => null }, () => ({
        open: false,
      }));
      await Promise.all([refresh("imm"), refresh("imm")]);
      expect(api).toHaveBeenCalledExactlyOnceWith(
        "/api/providers/imm/refresh-dns",
        { method: "POST" },
      );
      expect(busy.mock.calls).toEqual([
        ["imm", true],
        ["imm", false],
      ]);
      expect(load).toHaveBeenCalledExactlyOnceWith({ silent: true });
      if (outcome === "failed") {
        expect(recover).toHaveBeenCalledExactlyOnceWith("imm", diagnostics);
        expect(toast).not.toHaveBeenCalled();
        for (const diagnostics of [undefined, null, {}]) {
          api.mockResolvedValueOnce({
            ok: false,
            error: { message: "当前订阅没有可用源文件" },
            data: { outcome, diagnostics },
          });
          await refresh("imm");
          expect(toast).toHaveBeenLastCalledWith(
            "当前订阅没有可用源文件",
            "error",
          );
        }
        expect(recover).toHaveBeenCalledOnce();
      } else if (outcome === "partial") {
        expect(toast).toHaveBeenCalledExactlyOnceWith(
          "子订阅已刷新，main 聚合异常",
          "warn",
        );
      } else {
        expect(toast).toHaveBeenCalledExactlyOnceWith("解析 IP 已刷新", "ok");
      }
    },
  );
  it("performs routine updates and logout without a confirmation", () => {
    const html = getAdminHtml();
    expect(html).toContain('onclick="doLogout()"');
    expect(html).not.toContain("ask('退出登录'");
    const quick = workspaceScript.slice(
      workspaceScript.indexOf("function quickUpdate"),
      workspaceScript.indexOf("function saveEdit"),
    );
    expect(quick).toContain("runUpdate(");
    expect(quick).not.toContain("ask(");
    expect(workspaceScript).toContain("loadActivity()");
    expect(html).toContain("ask('移除订阅'");
  });

  it("supports keyboard navigation and keeps modal focus inside the active dialog", () => {
    const html = getAdminHtml();
    expect(html).toContain('id="confirm-dialog"');
    expect(html).toContain("Escape");
    expect(html).toContain("ArrowDown");
    expect(html).toContain("aria-modal");
    expect(html).toContain("previous.focus(");
    expect(html).toContain("e.shiftKey");
  });

  it("keeps every sheet's close control above its scrollable content", () => {
    const html = getAdminHtml().split("<script>")[0]!;
    for (const [panel, field] of [
      ["add-subscription-section", "update-name"],
      ["edit-modal", "edit-name"],
      ["llm-add-panel", "llm-add-name"],
      ["llm-modal", "llm-name"],
      ["llm-view-modal", "llm-view-secret"],
      ["manual-copy", "copy-text"],
      ["shadowrocket-qr", "qr-image"],
      ["dns-recovery", "dns-kind"],
      ["find-modal", "find-value"],
      ["backup-picker-modal", "backup-picker-list"],
      ["meta-modal", "meta-content"],
    ] as const) {
      const form = html
        .split('id="' + panel + '"')[1]!
        .split(/<div id="[^"]+" class="modal-overlay"/)[0]!;
      expect(form).toMatch(
        /class="sheet-heading">.*aria-label="关闭".*<\/div>\s*<div class="sheet-body">/,
      );
      expect(form.indexOf('id="' + field + '"')).toBeGreaterThan(
        form.indexOf('class="sheet-body"'),
      );
    }
  });

  it("keeps focused fields above the phone keyboard without undoing a manual scroll", () => {
    expect(getAdminHtml()).toContain("interactive-widget=resizes-content");
    const code = workspaceScript.slice(
      workspaceScript.indexOf("const smallScreen ="),
      workspaceScript.indexOf(
        "document.querySelectorAll('.modal-overlay').forEach",
      ),
    );
    const viewport = new EventTarget();
    Object.assign(viewport, { height: 300, offsetTop: 24 });
    const frame: (() => void)[] = [];
    // A landscape phone can be wider than the narrow layout breakpoint.
    const touchScreen = Object.assign(new EventTarget(), { matches: false });
    let top = 350;
    const field = {
      matches: () => true,
      getBoundingClientRect: () => ({ top, bottom: top + 44, height: 44 }),
    };
    const sheet = {
      scrollTop: 0,
      getBoundingClientRect: () => ({ top: 93, bottom: 405, height: 312 }),
    };
    const outer = { ...sheet };
    const panel = {
      clientHeight: 405,
      style: { setProperty: vi.fn() },
      contains: () => true,
      querySelector: (selector: string) =>
        selector === ".sheet-body" ? sheet : outer,
    };
    const browser = Object.assign(new EventTarget(), {
      matchMedia: (query: string) => {
        touchScreen.matches = query.includes("(pointer: coarse)");
        return touchScreen;
      },
      visualViewport: viewport,
    });
    new Function("document", "window", "requestAnimationFrame", code)(
      { querySelector: () => panel, activeElement: field },
      browser,
      (callback: () => void) => frame.push(callback),
    );
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
    expect(frame).toHaveLength(1);
    frame.shift()!();
    expect(panel.style.setProperty).toHaveBeenCalledWith("--sheet-top", "24px");
    expect(panel.style.setProperty).toHaveBeenCalledWith(
      "--sheet-bottom",
      "81px",
    );
    expect(sheet.scrollTop).toBeGreaterThanOrEqual(70);
    // The title and close button live in the outer container.
    expect(outer.scrollTop).toBe(0);
    sheet.scrollTop = 50;
    viewport.dispatchEvent(new Event("scroll"));
    frame.shift()!();
    expect(sheet.scrollTop).toBe(50);
    top = 39;
    viewport.dispatchEvent(new Event("resize"));
    frame.shift()!();
    expect(sheet.scrollTop).toBeLessThan(50);
    expect(outer.scrollTop).toBe(0);
    // The layout can resize after the visual viewport. Don't count the keyboard twice.
    panel.clientHeight = 324;
    browser.dispatchEvent(new Event("resize"));
    frame.shift()!();
    expect(panel.style.setProperty).toHaveBeenLastCalledWith(
      "--sheet-bottom",
      "0px",
    );
    touchScreen.matches = false;
    sheet.scrollTop = 30;
    viewport.dispatchEvent(new Event("resize"));
    frame.shift()!();
    expect(sheet.scrollTop).toBe(30);
  });

  it("honors explicit DNS mode and persists it for either JSON updates or binary uploads", async () => {
    const html = getAdminHtml();
    expect(html).toContain('id="edit-dns"');
    expect(html).toContain('id="update-dns"');
    const api = vi.fn();
    const file = { size: 1 };
    const { usesAirportDns, publishSubscription } = new Function(
      "api",
      "document",
      html.slice(
        html.indexOf("function usesAirportDns("),
        html.indexOf("function openEditModal("),
      ) + "return { usesAirportDns, publishSubscription };",
    )(api, { getElementById: () => ({ files: [file] }) });
    expect(usesAirportDns("imm")).toBe(true);
    expect(usesAirportDns("imm", "off")).toBe(false);
    expect(usesAirportDns("jp")).toBe(false);
    expect(usesAirportDns("jp", "required")).toBe(true);
    await publishSubscription(
      "edit",
      "jp",
      "JP",
      "https://example.org",
      "ua",
      "auto",
      "required",
    );
    expect(JSON.parse(api.mock.calls[0]![1].body).dnsMode).toBe("required");
    await publishSubscription(
      "update",
      "imm",
      "匿名",
      "",
      "ua",
      "upload",
      "off",
    );
    expect(api.mock.calls[1]![1].headers["X-Vault-Dns-Mode"]).toBe("off");
    expect(api.mock.calls[1]![1].body).toBe(file);
    await publishSubscription(
      "quick",
      "jp",
      "JP",
      "https://example.org",
      "ua",
      "auto",
    );
    expect(JSON.parse(api.mock.calls[2]![1].body)).not.toHaveProperty(
      "fetchMode",
    );
    expect(JSON.parse(api.mock.calls[2]![1].body)).not.toHaveProperty(
      "dnsMode",
    );
  });

  it("uses the shared User-Agent presets without exposing slug in edit", () => {
    const html = getAdminHtml();
    const edit = html.slice(
      html.indexOf('id="edit-modal"'),
      html.indexOf('id="meta-modal"'),
    );

    expect(html).toContain('value="clash-verge/v2.4.5"');
    expect(html).toContain('value="clash.meta/1.19.20"');
    expect(html).toContain('value="SlClash clash-verge Platform/android"');
    expect(html).toContain('value="__custom__"');
    expect(edit).not.toContain("edit-slug");
    expect(edit).toContain("订阅地址");
  });
});

describe("global search", () => {
  function searchFixture() {
    const click = vi.fn();
    const input = { value: "" };
    const results = {
      innerHTML: "",
      addEventListener: vi.fn(),
      querySelector: () => ({ click }),
    };
    const doc = { addEventListener: vi.fn() };
    const script = workspaceScript.slice(
      workspaceScript.indexOf("let searching"),
    );
    const find = new Function(
      "document",
      "byId",
      "cachedProviders",
      "llmKeys",
      "esc",
      "icon",
      "const providersLoaded=true,llmLoaded=true;" +
        script +
        "\nreturn findItems;",
    )(
      doc,
      (id: string) => (id === "find-value" ? input : results),
      [{ name: "示例订阅", slug: "main", sourceUrl: "https://hidden.invalid" }],
      [{ name: "Demo Model", slug: "my-key", hint: { last4: "1234" } }],
      String,
      () => "",
    );
    const search = (value: string) => {
      input.value = value;
      find();
      return results.innerHTML;
    };
    return {
      search,
      input,
      click,
      keydown: doc.addEventListener.mock.calls[0]![1],
    };
  }

  it("matches names and identifiers only, without exposing URL or key hints", () => {
    const { search } = searchFixture();
    expect(search("示例")).toContain('data-found="main"');
    expect(search("MAIN")).toContain('data-type="list"');
    expect(search("demo")).toContain('data-found="my-key"');
    expect(search("my-key")).toContain('data-type="llm"');
    for (const hidden of ["hidden.invalid", "1234"]) {
      expect(search("")).not.toContain(hidden);
      expect(search(hidden)).toContain("没有匹配");
    }
  });

  it("lets IME composition finish and consumes Enter before returning focus", () => {
    const { input, click, keydown } = searchFixture();
    const event = { key: "Enter", target: input, preventDefault: vi.fn() };
    keydown({ ...event, isComposing: true });
    expect(click).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
    keydown(event);
    expect(click).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).toHaveBeenCalledBefore(click);
  });
});

describe("admin LLM credential UI", () => {
  it("adds a separate tab without disturbing the subscription table", () => {
    const html = getAdminHtml();

    expect(html).toContain('data-tab="llm"');
    expect(html).toContain('id="tab-llm"');
    expect(html).toContain("大模型密钥");
    expect(html).toContain('id="llm-keys-list"');
    expect(html).toContain('id="llm-modal"');
    expect(html).toContain('id="llm-store-note"');
    // The subscription list keeps its own markup and tab.
    expect(html).toContain('class="register"');
    expect(html).toContain('data-tab="list"');
  });

  it("collects only a name, identifier and secret, with a separate explicit add action", () => {
    const html = getAdminHtml();
    const form = html
      .slice(html.indexOf('id="llm-add-panel"'))
      .split("</form>")[0]!;
    expect(form.match(/<input /g)).toHaveLength(3);
    expect(form).toContain('id="llm-add-name"');
    expect(form).toContain('id="llm-add-slug"');
    expect(form).toContain('id="llm-add-key" required type="password"');
    expect(html).toContain('id="llm-add-trigger"');
  });

  it("drops transient data and results on logout", () => {
    const html = getAdminHtml();
    const reset = html.slice(
      html.indexOf("function showAuthScreen"),
      html.indexOf("function togglePassword"),
    );
    for (const part of [
      "sessionGeneration++",
      "pending.clear()",
      "resetActivity()",
      "llmKeys=[]",
      "pendingImportFile=null",
      "dismissModal",
      "webdav-password",
    ])
      expect(reset).toContain(part);
  });

  it("keeps the sealed credential rules in the inline script", () => {
    const html = getAdminHtml();

    expect(html).toContain("'/api/llm/keys'");
    expect(html).toContain("navigator.clipboard");
    expect(html).toContain("ask('确认删除','删除密钥“'");
    expect(html.match(/localStorage[^;]*?(?:;|$)/g)).toEqual([
      "localStorage.getItem('msv-theme');",
      "localStorage.setItem('msv-theme', root.dataset.theme);",
    ]);
    expect(html).not.toContain("Authorization");
    expect(html).not.toContain("sessionStorage");
    expect(html).not.toContain("ADMIN_TOKEN");
    expect(html).not.toContain("admin_token");
  });

  it("reads plaintext through POST and never through a URL", () => {
    const html = getAdminHtml();
    const start = html.indexOf("async function fetchLlmSecret");
    const end = html.indexOf("async function removeLlmKey", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = html.slice(start, end);

    expect(block).toContain("method: 'POST'");
    expect(block).toContain("navigator.clipboard.writeText(llmViewSecret)");
    expect(block).not.toContain("?apiKey=");
    expect(block).not.toContain("localStorage");
  });

  it("keeps the viewer to the key plus copy/close only", () => {
    const html = getAdminHtml();
    const modal = html.slice(
      html.indexOf('id="llm-view-modal"'),
      html.indexOf('id="llm-modal"'),
    );

    expect(modal).toContain('id="llm-view-title"');
    expect(modal).toContain('class="modal-subtitle">API 密钥<');
    expect(modal).toContain('id="llm-view-secret"');
    expect(modal).toContain('onclick="copyLlmPlain()"');
    expect(modal).toContain('aria-label="关闭" onclick="dismissModal()"');
    expect(workspaceScript).toContain(
      "panel.id === 'llm-view-modal') return closeLlmView()",
    );
    // Compact popup, and exactly two actions.
    expect(modal).toContain('class="modal modal-sm"');
    expect(modal).not.toContain('id="llm-view-name"');
    expect(modal).not.toContain('id="llm-view-slug"');
    expect(modal).not.toContain("toggleLlmPlain");
    expect(modal.match(/<button/g)).toHaveLength(2);
    // The value is fetched at open time, never rendered server-side.
    expect(modal).not.toContain("apiKey");

    // Row action opens the viewer; naming matches what it does.
    expect(html).toContain("openLlmView(");
    expect(html).toContain("查看</button>");
    expect(html).toContain("copyLlmDirect(slug, button)");
    expect(html).not.toContain("查看并复制");
    expect(html).not.toContain("copyLlmKey");
  });

  it("ships a standalone login page without console code or a session round trip", () => {
    const html = getLoginHtml();
    expect(html).toContain('id="auth-form"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain("/api/auth/login");
    expect(html).toContain("location.reload()");
    expect(html).not.toContain("/api/auth/session");
    expect(html).not.toContain('id="main-screen"');
    expect(html).not.toContain("/api/providers");
    const script = html.split("<script>")[1]!.split("</script>")[0]!;
    expect(() => new Function(script)).not.toThrow();
  });

  it("opens the verified console with secondary data loaded on demand", () => {
    const html = getAdminHtml();
    const open = html.slice(
      html.indexOf("function openWorkspace"),
      html.indexOf("function showAuthScreen"),
    );
    expect(open).toContain("showLoadingPlaceholders()");
    expect(open).toContain("openInitialPage()");
    const all = html.slice(
      html.indexOf("function openInitialPage"),
      html.indexOf("async function doLogout"),
    );
    expect(all).toContain("goTab(");
    expect(html).toMatch(
      /name === 'list' && !providersLoaded\)\s*loadProviders\(/,
    );
    expect(all).not.toMatch(/loadLlmKeys|loadHistory|loadWebDAVConfig/);
    expect(html).toContain("name === 'llm' && !llmLoaded");
    expect(html).toContain("function showLoadingPlaceholders()");
    expect(html).toContain("加载中...");
  });

  it("reflects credential mutations locally instead of refetching", () => {
    const html = getAdminHtml();

    expect(html).toContain("function upsertLlmKeyLocal");
    expect(html).toContain("function removeLlmKeyLocal");

    const add = html.slice(
      html.indexOf("async function saveLlmKey"),
      html.indexOf("async function saveLlmEdit"),
    );
    expect(add).toContain("upsertLlmKeyLocal");
    expect(add).not.toContain("loadLlmKeys({ silent: true })");

    const edit = html.slice(
      html.indexOf("async function saveLlmEdit"),
      html.indexOf("// --- View a credential ---"),
    );
    expect(edit).toContain("upsertLlmKeyLocal");
    expect(edit).not.toContain("loadLlmKeys({ silent: true })");

    const remove = html.slice(html.indexOf("async function removeLlmKey"));
    expect(remove).toContain("removeLlmKeyLocal");
    expect(remove).not.toContain("loadLlmKeys({ silent: true })");
  });

  it("routes edit, upload, add and quick refresh through one recorded operation", () => {
    const html = getAdminHtml();
    const update = html.slice(
      html.indexOf("async function runUpdate"),
      html.indexOf("async function quickUpdate"),
    );
    for (const action of [
      "pending.has(",
      "startUpdate(",
      "publishSubscription(",
      "finishUpdate(",
      "upsertProviderLocal(",
      "loadProviders(",
      "pending.delete(",
    ])
      expect(update).toContain(action);
    expect(html).toMatch(/runUpdate\(\s*batch \? 'batch' : 'quick',\s*slug/);
    expect(html).toContain(
      'id="update-all" class="btn btn-outline" onclick="updateAll()"',
    );
    expect(html).toContain("byId('update-all').hidden = name !== 'list'");
    expect(html).toMatch(/submitProvider\('edit',/);
    expect(html).toMatch(/submitProvider\('update',/);
    expect(html).toContain("application/octet-stream");
    expect(html).toContain("X-Vault-Name");
  });

  it("inserts the new credential before the server confirms, and rolls back", () => {
    const html = getAdminHtml();
    const add = html.slice(
      html.indexOf("async function saveLlmKey"),
      html.indexOf("async function saveLlmEdit"),
    );

    // The row is rendered on the click's tick, before the POST is awaited.
    expect(add.indexOf("upsertLlmKeyLocal(optimistic)")).toBeLessThan(
      add.indexOf("await api('/api/llm/keys'"),
    );
    // A rejected create must restore the previous state, not drop an existing
    // credential that happened to share the slug.
    expect(add).toContain("if (previous) upsertLlmKeyLocal(previous)");
    expect(add).toContain("else removeLlmKeyLocal(slug)");
  });

  it("titles the viewer with the credential name", () => {
    const html = getAdminHtml();
    const start = html.indexOf("async function openLlmView");
    const end = html.indexOf("async function copyLlmPlain", start);
    const block = html.slice(start, end);

    expect(block).toContain(
      "document.getElementById('llm-view-title').textContent",
    );
    expect(block).toContain("cached && cached.name ? cached.name : slug");
    // Name comes from the list cache, so it renders before the key arrives.
    expect(block).toContain("llmKeys.filter");
  });

  it("reveals the full key as soon as the viewer opens", () => {
    const html = getAdminHtml();
    const start = html.indexOf("async function openLlmView");
    const end = html.indexOf("async function copyLlmPlain", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = html.slice(start, end);

    // No second confirmation step: opening the popup shows the plaintext.
    expect(block).toContain("box.textContent = llmViewSecret");
    expect(block).not.toContain("LLM_MASK");
    expect(block).not.toContain("显示");
  });

  it("points at the on-screen value when the clipboard is blocked", () => {
    const html = getAdminHtml();
    const start = html.indexOf("async function copyLlmPlain");
    const end = html.indexOf("function closeLlmView", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = html.slice(start, end);

    // The value is already visible, so the fallback must not inject plaintext
    // into the status line.
    expect(block).toContain("请长按上方密钥手动复制");
    expect(block).not.toContain("+ llmViewSecret");
  });

  it("copies on demand without showing plaintext, and cancels stale requests", async () => {
    const html = getAdminHtml();
    const script = html.slice(
      html.indexOf("async function fetchLlmSecret"),
      html.indexOf("async function openLlmView"),
    );
    const data = { ok: true, data: { apiKey: "sample-test-key" } };
    const api = vi.fn().mockResolvedValue(data);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const showToast = vi.fn();
    const button = {
      disabled: false,
      isConnected: true,
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
    };
    const app = new Function(
      "api",
      "navigator",
      "showToast",
      "ClipboardItem",
      "let loggedIn=true, sessionGeneration=0, currentTab='llm';" +
        script +
        ";return {copyLlmDirect,logout(){sessionGeneration++}}",
    )(api, { clipboard: { writeText } }, showToast, undefined);
    await app.copyLlmDirect("demo", button);
    expect(api).toHaveBeenCalledWith("/api/llm/keys/demo/reveal", {
      method: "POST",
    });
    expect(writeText).toHaveBeenCalledWith(data.data.apiKey);
    expect(button.disabled).toBe(false);
    writeText.mockRejectedValueOnce(new Error("blocked"));
    await app.copyLlmDirect("demo", button);
    expect(showToast).toHaveBeenLastCalledWith(
      expect.stringContaining("手动复制"),
    );
    expect(JSON.stringify(showToast.mock.calls)).not.toContain(
      data.data.apiKey,
    );
    const pending = app.copyLlmDirect("demo", button);
    await app.copyLlmDirect("demo", button);
    app.logout();
    await pending;
    expect(api).toHaveBeenCalledTimes(3);
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  it("ignores late reveal results even when the same key has been reopened", async () => {
    const html = getAdminHtml();
    const script = html.slice(
      html.indexOf("let llmViewSlug"),
      html.indexOf("async function removeLlmKey"),
    );
    const createElement = () => ({
      textContent: "",
      disabled: false,
      classList: { add: vi.fn(), remove: vi.fn() },
    });
    const nodes = new Map<string, ReturnType<typeof createElement>>();
    const byId = (id: string) => {
      if (!nodes.has(id)) nodes.set(id, createElement());
      return nodes.get(id)!;
    };
    let complete!: (data: unknown) => void;
    const first = new Promise((resolve) => {
      complete = resolve;
    });
    const api = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({ ok: true, data: { apiKey: "second" } });
    const view = new Function(
      "api",
      "byId",
      "document",
      "const loggedIn=true,llmKeys=[];" +
        script +
        ";return {openLlmView,closeLlmView,copyLlmPlain,read:()=>llmViewSecret}",
    )(api, byId, { getElementById: byId });
    const pending = view.openLlmView("sample");
    expect(byId("llm-copy").disabled).toBe(true);
    await view.copyLlmPlain();
    expect(api).toHaveBeenCalledTimes(1);
    view.closeLlmView();
    await view.openLlmView("sample");
    complete({ ok: true, data: { apiKey: "first" } });
    await pending;
    expect(view.read()).toBe("second");
    expect(byId("llm-view-secret").textContent).toBe("second");
    expect(byId("llm-copy").disabled).toBe(false);
    view.closeLlmView();
    expect(view.read()).toBeNull();
    expect(byId("llm-view-secret").textContent).toBe("");
  });

  it("drops the plaintext when the viewer closes", () => {
    const html = getAdminHtml();
    const closeStart = html.indexOf("function closeLlmView");
    expect(closeStart).toBeGreaterThan(-1);
    const closeBlock = html.slice(closeStart, closeStart + 400);

    expect(closeBlock).toContain("llmViewSecret = null");
    expect(closeBlock).toContain(
      "document.getElementById('llm-view-secret').textContent = ''",
    );
    expect(closeBlock).toContain("classList.remove('show')");
  });

  it("wraps long credential values so the modal survives narrow screens", () => {
    const html = getAdminHtml();

    expect(html).toContain(".secret-value {");
    expect(html).toContain("word-break: break-all;");
    expect(html).toContain("overflow-wrap: anywhere;");
    expect(html).toContain("user-select: all;");
    expect(html).toContain(".modal-sm {");
  });
});

it("uses the deployed relay default and saved route until the user explicitly changes it", () => {
  for (const relay of [true, false]) {
    const html = getAdminHtml(relay);
    const mode = { value: "auto", dataset: { edited: "" } };
    const dns = { checked: false, dataset: {} };
    const sync = new Function(
      "byId",
      "cachedProviders",
      html.slice(
        html.indexOf("function usesAirportDns("),
        html.indexOf("async function publishSubscription("),
      ) + ";return syncDnsDefault",
    )(
      (id: string) => (id === "update-mode" ? mode : dns),
      [{ slug: "demo", fetchMode: "relay" }],
    );
    sync("imm");
    expect(mode.value).toBe(relay ? "relay" : "auto");
    expect(dns.checked).toBe(true);
    sync("demo");
    expect(mode.value).toBe("relay");
    sync("other");
    expect(mode.value).toBe("auto");
    mode.dataset.edited = "true";
    mode.value = "direct";
    sync("demo");
    expect(mode.value).toBe("direct");
  }
});

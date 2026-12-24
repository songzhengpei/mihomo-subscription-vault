import { describe, expect, it, vi } from "vitest";
import { activityHtml, activityScript } from "../src/ui/activity.ts";

// Exercise the exact code embedded by the Worker without a browser or storage.
function activityPage(...slugs: string[]) {
  let active = false;
  let now = 1_000_000;
  const element = () => ({
    hidden: false,
    disabled: false,
    value: "all",
    innerHTML: "",
    textContent: "",
    replaceChildren() {
      this.innerHTML = "";
    },
    classList: { contains: () => active },
    querySelector: () => ({ innerHTML: "" }),
    querySelectorAll: () => [],
    contains: () => false,
  });
  const elements = new Map(
    Array.from(activityHtml.matchAll(/id="([^"]+)"/g), (match) => [
      match[1]!,
      element(),
    ]),
  );
  const get = (id: string) => elements.get(id)!;
  elements.set("history-slug", element());
  elements.set("history-type", element());
  const feedback = new Map(slugs.map((slug) => [slug, element()]));
  const rows = slugs.map((slug) => ({
    dataset: { providerSlug: slug },
    querySelector: (selector: string) =>
      selector === ".feedback" ? feedback.get(slug) : null,
  }));
  const restoreFocus = vi.fn();
  const badge = element();
  const doc = {
    querySelectorAll(selector: string) {
      if (selector === "[data-activity-count]") return [badge];
      if (selector === "tr[data-provider-slug]") return rows;
      return [];
    },
  };
  const clock = class extends Date {
    static override now() {
      return now;
    }
  };
  const clearTimer = vi.fn();
  const setTimer = vi.fn(() => 7);
  const confirm = vi.fn(() => true);
  const api = vi.fn().mockResolvedValue({ ok: true, data: [] });
  const showToast = vi.fn();
  const providers: { slug: string; name: string }[] = [];
  const goTab = vi.fn((tab) => {
    active = tab === "activity";
    if (active) page.renderActivity();
  });
  const page = new Function(
    "document",
    "Date",
    "icon",
    "esc",
    "setInterval",
    "clearInterval",
    "ask",
    "goTab",
    "byId",
    "rememberRow",
    "historyLoaded",
    "cachedProviders",
    "loggedIn",
    "sessionGeneration",
    "api",
    "showToast",
    activityScript +
      ";return {startUpdate,finishUpdate,renderActivity,renderActivityNotice,loadActivity,clearActivity,hideResult,openActivityHistory,resetActivity,historyCached:()=>historyLoaded,logout(){loggedIn=false;sessionGeneration++;resetActivity()},login(){loggedIn=true}};",
  )(
    doc,
    clock,
    () => "",
    (str: string) => str.replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    setTimer,
    clearTimer,
    confirm,
    goTab,
    get,
    () => restoreFocus,
    true,
    providers,
    true,
    0,
    api,
    showToast,
  );
  return {
    ...page,
    get,
    badge,
    clearTimer,
    setTimer,
    confirm,
    api,
    showToast,
    providers,
    goTab,
    restoreFocus,
    advance: (ms: number) => (now += ms),
    list: () => get("activity-list").innerHTML,
    resultCount: () =>
      get("activity-list").innerHTML.match(/<li /g)?.length ?? 0,
    live: () => get("activity-live").textContent,
    notice: (slug = slugs[0]!) => feedback.get(slug)!.innerHTML,
  };
}

describe("subscription update activity", () => {
  it("labels the effective channel without exposing an unrecognized method", async () => {
    const page = activityPage("main");
    const local = page.startUpdate("main", "Main", "auto");
    page.renderActivity();
    expect(page.list()).toContain('class="activity-channel">自动<');
    expect(
      page.finishUpdate(local, { ok: true, data: { fetchMethod: "relay" } }),
    ).toBe("success");
    page.renderActivity();
    expect(page.list()).toContain('class="activity-channel">中继<');
    page.logout();
    page.login();
    page.api.mockResolvedValue({
      ok: true,
      data: [
        {
          method: "auto",
          trace: { attempts: [{ method: "direct" }, { method: "browser" }] },
        },
        { method: "direct" },
        { method: "upload" },
        { method: "relay" },
        { method: "<img>" },
        { method: "constructor" },
      ].map((item, i) => ({
        ...item,
        id: String(i),
        slug: "test",
        started: i,
        state: "failure",
      })),
    });
    await page.loadActivity();
    for (const channel of ["直连", "浏览器", "中继", "上传"]) {
      expect(page.list()).toContain(
        'class="activity-channel">' + channel + "<",
      );
    }
    expect(page.list()).not.toMatch(/constructor|img|自动/);
  });

  it("keeps a completed update until dismissed and retains the concise result in the list", () => {
    const page = activityPage("main");
    const id = page.startUpdate("main", "主订阅");
    expect(page.notice()).toContain("正在更新");
    expect(page.live()).toContain("主订阅 正在更新");
    expect(page.list()).toBe("");
    page.renderActivity();
    expect(page.get("activity-clear").disabled).toBe(true);
    page.finishUpdate(id, {
      ok: true,
      data: {
        isNew: true,
        fetchMethod: "relay",
        nodeCount: 108,
        elapsedMs: 12930,
        versionId: "20261215T123411Z-aabbccdd-123456789abcdef0",
        mainConfigSync: { status: "updated" },
      },
    });
    page.advance(60_000);
    page.renderActivity();
    expect(page.live()).toContain("主订阅 已完成");
    expect(page.notice()).toContain("更新完成");
    expect(page.list()).toContain("主订阅");
    expect(page.list()).not.toContain("<dl>");
    expect(page.notice()).not.toContain("<dl>");
    for (const text of [page.notice(), page.list()]) {
      expect(text).toContain("108 个节点");
      expect(text).toContain("12.93 秒");
      expect(text).not.toMatch(/私有中继|查看详情|20261215T|<details/);
    }
    page.hideResult(id);
    expect(page.notice()).toBe("");
    expect(page.list()).toContain("108 个节点");
    expect(page.badge.hidden).toBe(true);
    expect(page.clearTimer).toHaveBeenCalledWith(7);
  });

  it("distinguishes unchanged content and partial commits", () => {
    const page = activityPage("one", "imm");
    const id = page.startUpdate("one", "机场", "upload");
    expect(page.notice()).toContain("正在更新");
    page.advance(480);
    page.finishUpdate(id, {
      ok: true,
      data: {
        isNew: false,
        nodeCount: 0,
        mainConfigSync: { status: "unchanged" },
      },
    });
    expect(page.notice()).toContain("内容未变化");
    expect(page.notice()).not.toContain("主配置无需变更");
    expect(page.notice()).toContain("0 个节点");
    expect(page.notice()).toContain("480 毫秒");
    const imm = page.startUpdate("imm", "Imm");
    page.finishUpdate(imm, {
      ok: true,
      data: {
        settingsSaved: false,
        mainConfigSync: { status: "failed", message: "DNS 验证失败" },
      },
    });
    expect(page.notice("imm")).toContain("部分成功");
    expect(page.notice("imm")).toContain("来源设置未保存");
    expect(page.notice("imm")).toContain("主配置未同步");
    expect(page.notice("imm")).not.toContain("DNS");
    page.get("activity-filter").value = "partial";
    page.renderActivity();
    expect(page.list()).not.toContain("机场");
    expect(page.list()).toContain("主配置未同步");
    page.goTab("activity");
    expect(page.badge.textContent).toBe("1");
    page.get("activity-filter").value = "all";
    page.renderActivity();
    expect(page.badge.hidden).toBe(true);
    expect(page.notice("imm")).toContain("部分成功");
  });

  it("reports failed Shadowrocket generation inline and in current and legacy saved records", async () => {
    const page = activityPage("imm");
    const shadowrocketSync = { status: "failed", message: "private detail" };
    page.finishUpdate(page.startUpdate("imm", "Imm"), {
      ok: true,
      data: { shadowrocketSync },
    });
    expect(page.notice()).toContain("部分成功");
    expect(page.notice()).toContain("小火箭订阅生成失败");
    page.api.mockResolvedValueOnce({
      ok: true,
      data: [
        {
          id: "new",
          state: "success",
          slug: "new",
          started: 10,
          shadowrocketSync,
        },
        {
          id: "old",
          state: "partial",
          slug: "old",
          started: 20,
          reason: "private detail。小火箭订阅生成失败。来源设置未保存",
          settingsFailed: true,
        },
      ],
    });
    page.get("activity-filter").value = "partial";
    await page.loadActivity();
    expect(page.list().match(/小火箭订阅生成失败/g)).toHaveLength(3);
    expect(page.list()).toContain("来源设置未保存");
    expect(page.notice() + page.list()).not.toContain("private detail");
  });

  it("handles out-of-order responses, filtering and clearing without cancelling active work", async () => {
    const page = activityPage("a", "b");
    const first = page.startUpdate("a", "First");
    const second = page.startUpdate("b", "Second");
    expect(page.setTimer).toHaveBeenCalledTimes(1);
    expect(page.notice("a")).not.toContain("dismiss");
    page.finishUpdate(second, {
      ok: false,
      error: { message: "上游返回 HTTP 403" },
    });
    expect(page.notice("b")).toContain("访问被拒绝，请检查订阅链接");
    expect(page.notice("a")).toContain("正在更新");
    expect(page.live()).toContain("Second 更新失败 访问被拒绝，请检查订阅链接");
    expect(page.badge.textContent).toBe("2");
    expect(page.clearTimer).not.toHaveBeenCalled();
    page.goTab("activity");
    page.confirm.mockReturnValueOnce(false);
    await page.clearActivity();
    expect(page.list()).toContain("Second");
    await page.clearActivity();
    expect(page.list()).not.toContain("Second");
    expect(page.notice("b")).toBe("");
    expect(page.live()).toBe("");
    expect(page.list()).toContain("First");
    page.finishUpdate(first, { ok: true, data: { elapsedMs: 0 } });
    expect(page.notice()).toContain("0 毫秒");
    expect(page.clearTimer).toHaveBeenCalledWith(7);
    page.get("activity-filter").value = "failure";
    page.renderActivity();
    expect(page.list()).toContain("暂无符合条件的记录");
  });

  it("escapes untrusted text, drops secrets and ignores responses from a previous login", () => {
    const page = activityPage("name", "old", "new");
    const id = page.startUpdate("name", "<img>");
    page.finishUpdate(id, {
      ok: false,
      error: {
        message:
          "<script> https://host.test/path?token=sensitive token=anotherSecret",
      },
    });
    page.goTab("activity");
    expect(page.list()).toContain("&lt;img&gt;");
    expect(page.list() + page.notice()).not.toMatch(
      /<script>|host\.test|sensitive|anotherSecret/,
    );
    expect(activityScript).not.toMatch(/localStorage|sessionStorage|indexedDB/);
    const pending = page.startUpdate("old", "Previous user");
    page.resetActivity();
    expect(page.live()).toBe("");
    expect(page.notice("old")).toBe("");
    expect(page.notice("name")).toBe("");
    expect(page.badge.hidden).toBe(true);
    const next = page.startUpdate("new", "Next user");
    expect(next).not.toBe(pending);
    page.finishUpdate(pending, { ok: false, error: { message: "old result" } });
    expect(page.list()).not.toMatch(/Previous user|old result/);
    expect(page.live()).toContain("Next user");
  });

  it("keeps dismissal independent across subscriptions and refreshes", () => {
    const page = activityPage("a", "b");
    page.finishUpdate(page.startUpdate("a", "Old"), { ok: true, data: {} });
    const first = page.startUpdate("a", "First");
    const second = page.startUpdate("b", "Second");
    page.finishUpdate(second, { ok: false, error: { message: "上游超时" } });
    page.finishUpdate(first, { ok: true, data: { nodeCount: 3 } });
    expect(page.notice("a")).toContain("3 个节点");
    expect(page.notice("b")).toContain("连接超时");
    const secondMarkup = page.notice("b");
    page.restoreFocus.mockClear();
    page.hideResult(first);
    expect(page.restoreFocus).toHaveBeenCalledOnce();
    page.renderActivityNotice();
    expect(page.notice("a")).toBe("");
    expect(page.notice("b")).toBe(secondMarkup);
    page.goTab("activity");
    expect(page.list()).toContain("First");
    expect(page.list()).toContain("连接超时");
  });

  it("keeps 100 completed results plus pending updates, even for a very slow request", () => {
    const page = activityPage("slow");
    const slow = page.startUpdate("slow", "Slow");
    for (let i = 0; i < 101; i++) {
      page.finishUpdate(page.startUpdate("fast", "Result-" + i), {
        ok: true,
        data: {},
      });
    }
    expect(page.list()).toBe("");
    page.goTab("activity");
    expect(page.resultCount()).toBe(101);
    expect(page.list()).not.toContain("Result-0<");
    expect(page.notice()).toContain("正在更新");
    page.finishUpdate(slow, { ok: true, data: {} });
    expect(page.resultCount()).toBe(100);
    expect(page.notice()).toContain("更新完成");
    expect(page.clearTimer).toHaveBeenCalledOnce();
  });

  it("opens all saved versions without a stale filter or cache", () => {
    const page = activityPage();
    page.get("history-slug").value = "main";
    page.get("history-type").value = "upload";
    page.openActivityHistory();
    expect(page.get("history-slug").value).toBe("");
    expect(page.get("history-type").value).toBe("all");
    expect(page.historyCached()).toBe(false);
    expect(page.goTab).toHaveBeenCalledWith("history");
  });
});

function deferredResponse() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("saved activity", () => {
  const legacy = {
    id: "legacy-id",
    slug: "old-sub",
    started: 900_000,
    state: "success",
    legacy: true,
  };

  it("loads history after login without treating old records as new inline results or inventing details", async () => {
    const page = activityPage("old-sub");
    page.providers.push({ slug: "old-sub", name: "历史订阅" });
    page.api.mockResolvedValue({ ok: true, data: [legacy] });
    await page.loadActivity();
    expect(page.api).toHaveBeenCalledWith("/api/activity");
    expect(page.list()).toContain("历史订阅");
    expect(page.list()).not.toMatch(
      /NaN|undefined|已保存|版本号|完成时间|节点|秒|获取方式/,
    );
    expect(page.badge.hidden).toBe(true);
    expect(page.notice()).toBe("");
    expect(page.live()).toBe("");
    expect(page.get("activity-clear").disabled).toBe(false);
    page.logout();
    expect(page.list()).not.toContain("历史订阅");
    page.login();
    await page.loadActivity();
    expect(page.list()).toContain("历史订阅");
  });

  it("merges live and persisted results by activityId, keeps unsaved results and sorts by start", async () => {
    const page = activityPage("main");
    const pending = page.startUpdate("main", "Main");
    page.api.mockResolvedValue({
      ok: true,
      data: [
        legacy,
        legacy,
        {
          id: "server-main",
          slug: "main",
          started: 1_000_000,
          state: "success",
          nodes: 1,
        },
        {
          id: "server-partial",
          slug: "partial-sub",
          started: 950_000,
          state: "partial",
          sync: "failed",
          isNew: false,
          elapsed: 1250,
          method: "upload",
          nodes: 0,
          settingsFailed: true,
          version: "v1",
          reason: "DNS 超时",
        },
      ],
    });
    await page.loadActivity();
    page.finishUpdate(pending, {
      ok: true,
      activityId: "server-main",
      data: { nodeCount: 2 },
    });
    page.advance(10);
    page.finishUpdate(page.startUpdate("unsaved", "Local"), {
      ok: false,
      error: { message: "离线" },
    });
    await page.loadActivity();
    expect(page.resultCount()).toBe(4);
    expect(page.list()).toMatch(
      /Local[\s\S]+Main[\s\S]+partial-sub[\s\S]+old-sub/,
    );
    expect(page.list()).not.toContain("1 个节点");
    expect(page.badge.textContent).toBe("2");
    expect(page.notice()).toContain("2 个节点");
    page.get("activity-filter").value = "partial";
    page.renderActivity();
    expect(page.resultCount()).toBe(1);
    expect(page.list()).toContain("来源设置未保存");
    expect(page.list()).toContain("主配置未同步");
    expect(page.list()).not.toMatch(/DNS|v1|文件上传/);
  });

  it("redacts URLs and credentials in returned records, escaping markup and keeping ids out of the DOM", async () => {
    const page = activityPage();
    page.providers.push({ slug: "test", name: "https://example.invalid/name" });
    page.api.mockResolvedValue({
      ok: true,
      data: [
        {
          id: "<script>private-id",
          slug: "test",
          started: 5,
          state: "failure",
          reason:
            '<img> HTTP 403 https://example.invalid/api?token=abcd "token":"short" bearer credential',
          version: "token=hiddenValue",
        },
        {
          id: "test2",
          slug: "https://example.invalid/path",
          started: 4,
          state: "success",
        },
        { id: "bad", slug: "broken", started: 1e30, state: "success" },
      ],
    });
    await page.loadActivity();
    expect(page.list()).not.toMatch(
      /example\.invalid|abcd|short|credential|private-id|hiddenValue|<img>|broken/,
    );
    expect(page.list()).toContain("访问被拒绝");
    expect(page.list()).not.toContain("HTTP 403");
  });

  it("omits internal diagnostics both live and after signing in again", async () => {
    const page = activityPage("main");
    const id = "1234567890abcdef";
    const trace = {
      mode: "auto",
      bytes: 345,
      format: "full-config",
      inline: 3,
      providers: 2,
      dependencyNodes: 100,
      excluded: 4,
      attempts: [
        { method: "direct", status: 403, ms: 55 },
        { method: "relay", status: 200, ms: 430 },
      ],
      timings: { metadata: 2, fetch: 485, validation: 8, publish: 15 },
    };
    const local = page.startUpdate("main", "Demo");
    page.finishUpdate(local, {
      ok: true,
      activityId: id,
      trace,
      data: { nodeCount: 99, isNew: true, fetchMethod: "relay" },
    });
    const check = (text: string) => {
      expect(text).toContain("99 个节点");
      expect(text).not.toMatch(
        /HTTP|字节|分订阅|私有中继|发布版本|请求编号|分段耗时/,
      );
      expect(text).not.toContain(id);
    };
    check(page.notice("main"));
    page.logout();
    page.login();
    page.api.mockResolvedValue({
      ok: true,
      data: [
        { id, trace, slug: "main", state: "success", started: 123, nodes: 99 },
      ],
    });
    await page.loadActivity();
    check(page.list());
  });

  it("ignores superseded loads and responses arriving after logout", async () => {
    const page = activityPage();
    const stale = deferredResponse();
    page.api
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({ ok: true, data: [legacy] });
    const first = page.loadActivity();
    await page.loadActivity();
    stale.resolve({ ok: true, data: [] });
    await first;
    expect(page.list()).toContain("old-sub");
    page.api.mockResolvedValueOnce({ ok: true, data: [legacy] });
    const last = page.loadActivity();
    page.logout();
    page.login();
    await last;
    expect(page.list()).not.toContain("old-sub");
  });

  it("offers retry after a failed load, preserving existing results on errors", async () => {
    const page = activityPage();
    page.goTab("activity");
    page.api
      .mockRejectedValueOnce(new Error("secret"))
      .mockResolvedValueOnce({ ok: true, data: [legacy] })
      .mockResolvedValueOnce({ ok: false });
    await page.loadActivity();
    expect(page.list()).toContain("重试");
    expect(page.list()).not.toContain("secret");
    await page.loadActivity();
    await page.loadActivity();
    expect(page.list()).toContain("old-sub");
    expect(page.showToast).toHaveBeenCalledOnce();
  });

  it("clears only after DELETE succeeds and preserves updates completed during the request", async () => {
    const page = activityPage("new");
    page.api
      .mockResolvedValueOnce({ ok: true, data: [legacy] })
      .mockResolvedValueOnce({ ok: false });
    await page.loadActivity();
    await page.clearActivity();
    expect(page.api).toHaveBeenLastCalledWith("/api/activity", {
      method: "DELETE",
    });
    expect(page.list()).toContain("old-sub");
    expect(page.showToast).toHaveBeenCalledOnce();
    const stale = deferredResponse(),
      deletion = deferredResponse();
    page.api
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(deletion.promise);
    const loading = page.loadActivity();
    const id = page.startUpdate("new", "Fresh");
    const clearing = page.clearActivity();
    await Promise.resolve();
    expect(page.get("activity-clear").disabled).toBe(true);
    expect(page.list()).toContain("old-sub");
    page.finishUpdate(id, { ok: true, data: {} });
    deletion.resolve({ ok: true });
    await clearing;
    stale.resolve({ ok: true, data: [legacy] });
    await loading;
    expect(page.list()).not.toContain("old-sub");
    expect(page.list()).toContain("Fresh");
    expect(page.notice()).toContain("更新完成");
  });
});

it("marks an otherwise successful child update partial if main failed", () => {
  const page = activityPage("flower");
  const id = page.startUpdate("flower", "Flower", "upload");
  page.finishUpdate(id, {
    ok: true,
    data: { aggregateFailed: true, shadowrocketSync: { status: "ready" } },
  });
  expect(page.notice("flower")).toContain("main 聚合更新失败");
});

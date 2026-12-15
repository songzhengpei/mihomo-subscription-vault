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
    activityScript +
      ";return {startUpdate,finishUpdate,renderActivity,renderActivityNotice,clearActivity,toggleDetail,hideResult,openActivityHistory,resetActivity,historyCached:()=>historyLoaded};",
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
  );
  return {
    ...page,
    get,
    badge,
    clearTimer,
    setTimer,
    confirm,
    goTab,
    restoreFocus,
    advance: (ms: number) => (now += ms),
    list: () => get("activity-list").innerHTML,
    live: () => get("activity-live").textContent,
    notice: (slug = slugs[0]!) => feedback.get(slug)!.innerHTML,
  };
}

describe("subscription update activity", () => {
  it("keeps a completed update until dismissed and retains the full result in the list", () => {
    const page = activityPage("main");
    const id = page.startUpdate("main", "主订阅");
    expect(page.notice()).toContain("正在更新");
    expect(page.live()).toContain("主订阅 正在更新");
    expect(page.get("activity-clear").disabled).toBe(true);
    page.finishUpdate(id, {
      ok: true,
      data: {
        isNew: true,
        fetchMethod: "relay",
        nodeCount: 108,
        elapsedMs: 12930,
        versionId: "20261215T123411Z-aabbccdd",
        mainConfigSync: { status: "updated" },
      },
    });
    page.advance(60_000);
    page.renderActivity();
    expect(page.live()).toContain("主订阅 已完成");
    expect(page.notice()).toContain("更新完成");
    expect(page.list()).toContain("主订阅");
    for (const field of [
      "已发布新版本",
      "主配置已同步",
      "私有中继",
      "108 个节点",
      "12.93 秒",
    ]) {
      expect(page.notice()).toContain(field);
      expect(page.list()).toContain(field);
    }
    page.hideResult(id);
    expect(page.notice()).toBe("");
    expect(page.list()).toContain("20261215T123411Z-aabbccdd");
    expect(page.badge.hidden).toBe(true);
    expect(page.clearTimer).toHaveBeenCalledWith(7);
  });

  it("distinguishes file updates, unchanged content and partial commits", () => {
    const page = activityPage("one", "imm");
    const id = page.startUpdate("one", "机场", "upload");
    expect(page.notice()).toContain("文件上传");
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
    expect(page.notice()).toContain("主配置无需变更");
    expect(page.notice()).toContain("0 个节点");
    expect(page.notice()).toContain("480 毫秒");
    page.finishUpdate(page.startUpdate("imm", "Imm"), {
      ok: true,
      data: {
        settingsSaved: false,
        mainConfigSync: { status: "failed", message: "DNS 验证失败" },
      },
    });
    expect(page.notice("imm")).toContain("部分成功");
    expect(page.notice("imm")).toContain("来源设置未保存");
    expect(page.notice("imm")).toContain("DNS 验证失败");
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
    expect(page.notice("b")).toContain("上游返回 HTTP 403");
    expect(page.notice("a")).toContain("正在更新");
    expect(page.live()).toContain("Second 更新失败 上游返回 HTTP 403");
    expect(page.badge.textContent).toBe("2");
    expect(page.clearTimer).not.toHaveBeenCalled();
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

  it("keeps details and dismissal independent across subscriptions and refreshes", () => {
    const page = activityPage("a", "b");
    page.finishUpdate(page.startUpdate("a", "Old"), { ok: true, data: {} });
    const first = page.startUpdate("a", "First");
    const second = page.startUpdate("b", "Second");
    page.toggleDetail(second);
    page.finishUpdate(second, { ok: false, error: { message: "上游超时" } });
    page.finishUpdate(first, { ok: true, data: { nodeCount: 3 } });
    expect(page.notice("a")).toContain('aria-expanded="false"');
    expect(page.notice("b")).toContain('aria-expanded="true"');
    const secondMarkup = page.notice("b");
    page.restoreFocus.mockClear();
    page.toggleDetail(first);
    expect(page.restoreFocus).toHaveBeenCalledOnce();
    expect(page.notice("a")).toContain('aria-expanded="true"');
    page.hideResult(first);
    page.renderActivityNotice();
    expect(page.notice("a")).toBe("");
    expect(page.notice("b")).toBe(secondMarkup);
    expect(page.list()).toContain("First");
    expect(page.list()).toContain("上游超时");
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
    expect(page.get("activity-total").textContent).toBe("101 条");
    expect(page.list()).not.toContain("Result-0<");
    expect(page.notice()).toContain("正在更新");
    page.finishUpdate(slow, { ok: true, data: {} });
    expect(page.get("activity-total").textContent).toBe("100 条");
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

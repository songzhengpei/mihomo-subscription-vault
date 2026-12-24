import { describe, expect, it, vi } from "vitest";
import { libraryHtml, libraryScript } from "../src/ui/library.ts";
import { iconSprite } from "../src/ui/icons.ts";

function createView() {
  const nodes = new Map<
    string,
    {
      value: string;
      innerHTML: string;
      textContent: string;
      addEventListener: ReturnType<typeof vi.fn>;
    }
  >();
  const getElementById = (id: string) => {
    if (!nodes.has(id))
      nodes.set(id, {
        value: "",
        innerHTML: "",
        textContent: "",
        addEventListener: vi.fn(),
      });
    return nodes.get(id)!;
  };
  getElementById("history-type").value = "all";
  const esc = (input: string) =>
    String(input)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll('"', "&quot;");
  const icons = new Set<string>();
  const copyLlmDirect = vi.fn();
  const openLlmView = vi.fn();
  const removeLlmKey = vi.fn();
  const view = new Function(
    "document",
    "esc",
    "icon",
    "maskedLlmHint",
    "copyLlmDirect",
    "openLlmView",
    "removeLlmKey",
    libraryScript +
      "\nreturn {renderHistory, renderLlmKeys, renderVersionDetails};",
  )(
    { getElementById },
    esc,
    (name: string) => {
      icons.add(name);
      return "";
    },
    (key: { hint: { last4: string }; secretPresent: boolean }) =>
      key.secretPresent ? "••••" + esc(key.hint.last4) : "密文缺失",
    copyLlmDirect,
    openLlmView,
    removeLlmKey,
  );
  return {
    getElementById,
    icons,
    copyLlmDirect,
    openLlmView,
    removeLlmKey,
    ...view,
  };
}

describe("Credential, history and backup screens", () => {
  it("lets the shared dialog manager capture the trigger before moving focus", () => {
    expect(libraryScript).not.toContain(".focus(");
  });

  it("shows escaped version details without raw JSON or internal identifiers", () => {
    const { renderVersionDetails } = createView();
    const entry = {
      slug: "main",
      name: "<img src=x>",
      version: {
        versionId: "v-1</pre><script>",
        createdAt: "2026-12-15T05:00:00Z",
        sourceHost: "manual",
        sha256Prefix: "71f3ba0e",
        contentLength: 1536,
        nodeCount: 0,
        isCurrent: true,
      },
    };
    const markup = renderVersionDetails(entry);
    expect(markup).toContain("当前版本");
    expect(markup).toContain("手动上传");
    expect(markup).toContain("1.5 KB");
    expect(markup).not.toMatch(/SHA-256|71f3ba0e|v-1|原始 JSON|<pre>/);
    expect(markup).toContain("<dt>节点数</dt><dd>0</dd>");
    expect(markup).toContain("&lt;img");
    expect(markup).not.toContain("<img");
    expect(markup).not.toContain("<script>");
    expect(markup).not.toContain("undefined");
  });
  it("leaves global search and adding keys to the shared header", () => {
    expect(libraryHtml + libraryScript).not.toContain("llm-search");
    expect(libraryHtml).not.toContain('id="llm-add-trigger"');
    expect(libraryHtml).toContain('id="llm-add-panel"');
    expect(libraryHtml).not.toContain("仅显示密钥末四位");
    expect(libraryHtml).not.toContain("均不包含 API 密钥");
    expect(libraryHtml).not.toMatch(
      /刷新列表|llm-count|llm-slug-help|lib-hint/,
    );
  });
  it("renders only the masked hint and prevents revealing missing secrets", () => {
    const { renderLlmKeys, getElementById, icons } = createView();
    const keys = [
      {
        name: "<demo>",
        slug: "work",
        secretPresent: true,
        hint: { last4: "99ea" },
        apiKey: "never-render-this",
      },
    ];
    const rows = getElementById("llm-keys-list");
    renderLlmKeys(keys);
    expect(rows.innerHTML).toContain("&lt;demo>");
    expect(rows.innerHTML).toContain("••••99ea");
    expect(rows.innerHTML).not.toContain("never-render-this");
    expect(rows.innerHTML).toContain(
      'data-lib-action="copy">复制密钥</button>',
    );
    expect(rows.innerHTML).toContain('data-lib-action="view">查看</button>');
    renderLlmKeys([{ ...keys[0], secretPresent: false }]);
    expect(rows.innerHTML).not.toContain("99ea");
    expect(rows.innerHTML).toContain('data-lib-action="copy" disabled');
    expect(rows.innerHTML).toContain('data-lib-action="view" disabled');
    expect(rows.innerHTML).toContain('data-lib-action="edit">编辑</button>');
    expect(rows.innerHTML).toContain('data-lib-action="delete"');
    renderLlmKeys([]);
    expect(rows.innerHTML).toContain("还没有密钥");
    expect(rows.innerHTML).not.toContain("data-llm-slug=");
    for (const name of icons)
      expect(iconSprite).toContain('id="v-' + name + '"');
  });
  it("copies directly without opening the viewer and ignores disabled actions", () => {
    const { getElementById, copyLlmDirect, openLlmView, removeLlmKey } =
      createView();
    const click =
      getElementById("llm-keys-list").addEventListener.mock.calls[0][1];
    const trigger = (libAction: string, disabled = false) => {
      const button = {
        disabled,
        dataset: { libAction },
        closest: () => ({ dataset: { llmSlug: "work" } }),
      };
      click({ target: { closest: () => button } });
      return button;
    };
    trigger("copy", true);
    trigger("view", true);
    expect(copyLlmDirect).not.toHaveBeenCalled();
    const button = trigger("copy");
    expect(copyLlmDirect).toHaveBeenCalledWith("work", button);
    expect(openLlmView).not.toHaveBeenCalled();
    trigger("view");
    expect(openLlmView).toHaveBeenCalledWith("work");
    expect(copyLlmDirect).toHaveBeenCalledTimes(1);
    trigger("delete", true);
    const deleteButton = trigger("delete");
    expect(removeLlmKey).toHaveBeenCalledExactlyOnceWith("work", deleteButton);
  });
  it("selects current or previous snapshots, never offering to remove a live one", () => {
    const { renderHistory, getElementById, icons } = createView();
    const entries = [false, true].map((isCurrent) => ({
      name: "Main",
      slug: "main",
      version: {
        versionId: isCurrent ? "new" : "old",
        createdAt: isCurrent ? "2026-01-02" : "2026-01-01",
        isCurrent,
        contentLength: 1024,
        nodeCount: 4,
        sourceHost: "raw.example",
      },
    }));
    const rows = getElementById("history-list");
    renderHistory(entries, "");
    expect(rows.innerHTML.indexOf('data-history-version="new"')).toBeLessThan(
      rows.innerHTML.indexOf('data-history-version="old"'),
    );
    expect(entries[0]!.version.versionId).toBe("old");
    getElementById("history-type").value = "current";
    renderHistory(entries, "main");
    expect(rows.innerHTML).not.toContain('data-lib-action="rollback"');
    expect(rows.innerHTML).not.toContain('data-lib-action="delete"');
    expect(rows.innerHTML).toContain('data-lib-action="download"');
    getElementById("history-type").value = "past";
    renderHistory(entries, "main");
    expect(rows.innerHTML).toContain('data-lib-action="rollback"');
    expect(rows.innerHTML).toContain('data-lib-action="delete"');
    for (const name of icons)
      expect(iconSprite).toContain('id="v-' + name + '"');
  });
  it("provides labelled controls, keyboard file access and live backup feedback", () => {
    const ids = [...libraryHtml.matchAll(/\sid="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, id] of libraryHtml.matchAll(/<label[^>]*for="([^"]+)"/g))
      expect(ids).toContain(id);
    expect(libraryHtml).not.toContain("ZIP 不含 API 密钥");
    for (const id of [
      "unified-export-status",
      "import-status",
      "webdav-status",
      "webdav-config-status",
    ])
      expect(libraryHtml).toContain(
        `id="${id}" class="status-msg" role="status"`,
      );
    expect(libraryHtml).toContain('id="import-file-name">选择 ZIP 文件');
    expect(libraryHtml).toContain(
      'placeholder="/clash-verge-rev-backup" value="/clash-verge-rev-backup"',
    );
    expect(libraryHtml).toContain('class="modal-overlay"');
    expect(libraryHtml).toContain('id="llm-add-key" required type="password"');
    for (const [, name] of libraryHtml.matchAll(/href="#v-([^"]+)"/g))
      expect(iconSprite).toContain('id="v-' + name + '"');
  });
});

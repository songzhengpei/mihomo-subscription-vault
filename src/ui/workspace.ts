import { svg } from "./icons.ts";
import { appName, brand } from "./identity.ts";

export const pages = {
  list: "订阅列表",
  llm: "API 密钥",
  backup: "备份与恢复",
  activity: "更新记录",
  history: "历史版本",
} as const;

function tab(
  key: Exclude<keyof typeof pages, "history">,
  label: string,
  short = label,
) {
  const glyph = {
    list: "list",
    llm: "key",
    backup: "archive",
    activity: "activity",
  }[key];
  return `<button class="tab" data-tab="${key}" aria-label="${label}">
    ${svg(glyph)}<span>${label}</span><span class="brief">${short}</span>
    ${key === "activity" ? "<small data-activity-count hidden></small>" : ""}
  </button>`;
}

export function renderMasthead(): string {
  return `
<header class="mast">
  <button class="home" aria-label="${appName}，返回订阅列表" onclick="goTab('list')">${brand}</button>
  <nav aria-label="主要功能">
    ${tab("list", "订阅")}
    ${tab("llm", pages.llm, "密钥")}
    ${tab("backup", pages.backup, "备份")}
    ${tab("activity", pages.activity, "记录")}
  </nav>
  <div class="tools">
    <button class="search-trigger" aria-label="搜索订阅和密钥" aria-keyshortcuts="/" onclick="openFind()">
      ${svg("search")}<span>搜索</span><kbd>/</kbd>
    </button>
    <button class="icon-btn theme-trigger" title="切换明暗" aria-label="切换明暗" onclick="swapTheme()">
      <svg width="19" height="19" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="1.55"/>
        <path d="M10 2a8 8 0 0 1 0 16z" fill="currentColor"/>
      </svg>
    </button>
    <button id="user-actions" class="icon-btn" aria-label="退出登录" title="退出登录" onclick="doLogout()">${svg("log-out")}</button>
  </div>
</header>`;
}

export const masthead = renderMasthead();

export function renderHeading(): string {
  return `
<button class="return" hidden onclick="goTab('list')">← 返回订阅</button>
<div class="headline">
  <h1 id="page-title">${pages.list}</h1>
  <div class="headline-actions">
    <button id="update-all" class="btn btn-outline" onclick="updateAll()" title="更新在线订阅，跳过 main、上传型和更新中的订阅" disabled>${svg("refresh-cw", 16)}全部更新</button>
    <button id="add-provider" class="btn btn-primary" onclick="openAdd()">${svg("plus", 17)}添加订阅</button>
    <button id="llm-add-trigger" class="btn btn-primary" onclick="openLlmAdd()" hidden>${svg("plus", 17)}添加密钥</button>
  </div>
</div>`;
}

export const heading = renderHeading();

export const subscriptions = `
<section aria-label="订阅列表">
  <div id="update-all-status" role="status" aria-live="polite"></div>
  <div id="providers-list"></div>
</section>`;

export function sheetHeading(
  title: string,
  glyph: string,
  id = "",
  native = false,
) {
  const label = id ? ` id="${id}"` : "";
  const close = native
    ? 'type="submit" value="dismiss"'
    : 'onclick="dismissModal()" type="button"';
  return `<div class="sheet-heading"><span class="tile">${svg(glyph, 20)}</span><h3${label}>${title}</h3><button class="icon-btn" aria-label="关闭" ${close}>${svg("x")}</button></div>`;
}

export const utilityDialogs = `
<div id="find-modal" class="modal-overlay">
  <div class="modal">
    ${sheetHeading("搜索", "search")}
    <div class="sheet-body">
      <input placeholder="搜索订阅或 API 密钥的名称、标识" aria-label="搜索订阅或 API 密钥" id="find-value" type="search" autocomplete="off" oninput="findItems()">
      <div id="find-results"></div>
    </div>
  </div>
</div>
<div id="manual-copy" class="modal-overlay">
  <div class="modal modal-sm">
    ${sheetHeading("手动复制链接", "copy")}
    <div class="sheet-body">
      <textarea id="copy-text" aria-label="待复制的链接" rows="4" readonly></textarea>
    </div>
    <div class="modal-actions">
      <button class="btn btn-primary" onclick="document.getElementById('copy-text').select()">全选链接</button>
    </div>
  </div>
</div>
<dialog id="confirm-dialog" aria-labelledby="confirm-title" aria-describedby="confirm-body">
  <form method="dialog">
    ${sheetHeading("", "circle-alert", "confirm-title", true)}
    <p class="sheet-body" id="confirm-body"></p>
    <div class="modal-actions">
      <button value="cancel" class="btn btn-outline" autofocus>取消</button>
      <button id="confirm-ok" value="ok" class="btn btn-primary">确认</button>
    </div>
  </form>
</dialog>
<div id="sub-menu" class="sub-menu" role="group" tabindex="-1" hidden></div>
<div id="toast" role="status" aria-live="polite"></div>`;

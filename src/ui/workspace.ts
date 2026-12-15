import { svg } from "./icons.ts";
import { brand } from "./identity.ts";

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
  return `<button class="tab" data-tab="${key}" aria-label="${label}">
    <span>${label}</span><span class="brief">${short}</span>
    ${key === "activity" ? "<small data-activity-count hidden></small>" : ""}
  </button>`;
}

export const masthead = `
<header class="mast">
  <button class="home" aria-label="保管库，返回订阅列表" onclick="goTab('list')">${brand}</button>
  <nav aria-label="主要功能">
    ${tab("list", "订阅")}
    ${tab("llm", pages.llm)}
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
    <button id="user-actions" class="icon-btn" aria-label="退出登录" title="退出登录" onclick="requestLogout()">${svg("log-out")}</button>
  </div>
</header>`;

export const heading = `
<button class="return" hidden onclick="goTab('list')">← 返回订阅</button>
<div class="headline">
  <h1 id="page-title">${pages.list}</h1>
  <div class="headline-actions">
    <label class="slim-filter">
      <select id="sub-filter" aria-label="筛选获取方式" onchange="filterSubscriptions()">
        <option value="">全部方式</option>
        <option value="auto">自动</option>
        <option value="direct">直连</option>
        <option value="relay">私有中继</option>
        <option value="browser">浏览器</option>
        <option value="upload">文件上传</option>
      </select>${svg("chevron-down", 14)}
    </label>
    <button id="add-provider" class="btn btn-primary" onclick="openAdd()">${svg("plus", 17)}添加订阅</button>
    <button id="llm-add-trigger" class="btn btn-primary" onclick="openLlmAdd()" hidden>${svg("plus", 17)}添加密钥</button>
  </div>
</div>`;

export const subscriptions = `
<section aria-label="订阅列表">
  <div id="providers-list"></div>
  <footer>
    <span id="match-count" aria-live="polite"></span>
    <button class="reload" onclick="refreshList(this)">${svg("refresh-cw", 14)}刷新列表</button>
  </footer>
</section>`;

export const utilityDialogs = `
<div id="find-modal" class="modal-overlay">
  <div class="modal">
    <div class="sheet-heading">
      <h3>搜索</h3>
      <button onclick="dismissModal()" aria-label="关闭搜索" class="icon-btn">${svg("x")}</button>
    </div>
    <input placeholder="搜索订阅或 API 密钥的名称、标识" aria-label="搜索订阅或 API 密钥" id="find-value" type="search" autocomplete="off" oninput="findItems()">
    <div id="find-results"></div>
  </div>
</div>
<div id="manual-copy" class="modal-overlay">
  <div class="modal modal-sm">
    <h3>手动复制链接</h3>
    <p class="sync-hint">浏览器无法写入剪贴板，请复制下方链接。</p>
    <textarea id="copy-text" aria-label="待复制的链接" rows="4" readonly></textarea>
    <div class="modal-actions">
      <button class="btn btn-outline" onclick="dismissModal()">关闭</button>
      <button class="btn btn-primary" onclick="document.getElementById('copy-text').select()">全选链接</button>
    </div>
  </div>
</div>
<dialog id="confirm-dialog" aria-labelledby="confirm-title" aria-describedby="confirm-body">
  <form method="dialog">
    <h3 id="confirm-title"></h3>
    <p id="confirm-body"></p>
    <div class="modal-actions">
      <button value="cancel" class="btn btn-outline" autofocus>取消</button>
      <button id="confirm-ok" value="ok" class="btn btn-primary">确认</button>
    </div>
  </form>
</dialog>
<div id="sub-menu" class="sub-menu" hidden></div>
<div id="toast" role="status" aria-live="polite"></div>`;

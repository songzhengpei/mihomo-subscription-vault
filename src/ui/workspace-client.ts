import { appName } from "./identity.ts";
import { pages } from "./workspace.ts";
import { qrScript } from "./qr.ts";

export const workspaceScript =
  "const appName = " +
  JSON.stringify(appName) +
  ";const pages = " +
  JSON.stringify(pages) +
  ";" +
  qrScript +
  String.raw`
const byId = (id) => document.getElementById(id);
const icon = (name, size = 18) =>
  '<svg class="icon" aria-hidden="true" width="' +
  size +
  '" height="' +
  size +
  '" viewBox="0 0 24 24"><use href="#v-' +
  name +
  '"/></svg>';
let loggedIn = false,
  sessionGeneration = 0,
  currentTab = 'list';
let backToRow = null;
function goTab(name, push = true) {
  if (!loggedIn || !Object.hasOwn(pages, name)) return;
  closeMenu();
  cancelProviderDrag();
  const previous = currentTab;
  currentTab = name;
  document.querySelectorAll('.tab').forEach((tab) => {
    const active = tab.dataset.tab === (name === 'history' ? 'list' : name);
    tab.classList.toggle('active', active);
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });
  document
    .querySelectorAll('.tab-content')
    .forEach((el) => el.classList.toggle('active', el.id === 'tab-' + name));
  document.title = pages[name] + ' · ' + appName;
  byId('page-title').textContent = pages[name];
  byId('update-all').hidden = name !== 'list';
  byId('add-provider').hidden = name !== 'list';
  byId('llm-add-trigger').hidden = name !== 'llm';
  byId('llm-add-trigger').disabled = !llmStoreAvailable;
  document.querySelector('.return').hidden = name !== 'history';
  if (push && location.hash !== '#' + name) history.pushState({}, '', '#' + name);
  if (name === 'list' && !providersLoaded) loadProviders();
  if (name === 'history' && !historyLoaded) loadHistory();
  if (name === 'backup' && !webdavLoaded) {
    webdavLoaded = true;
    loadWebDAVConfig();
  }
  if (name === 'llm' && !llmLoaded) loadLlmKeys();
  if (name === 'activity') {
    loadActivity();
    if (!providersLoaded)
      loadProviders({ silent: true }).then(() => {
        if (loggedIn && currentTab === 'activity') renderActivity();
      });
  }
  if (previous === 'history' && name === 'list' && backToRow) {
    window.scrollTo(0, backToRow.y);
    const target = document.querySelector(
      '[data-provider-slug="' + CSS.escape(backToRow.slug) + '"] [data-sub=more]'
    );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  } else if (window.scrollY > 0) {
    window.scrollTo(0, 0);
  }
  if (name !== 'history') backToRow = null;
}
document
  .querySelectorAll('.tab')
  .forEach((t) => t.addEventListener('click', () => goTab(t.dataset.tab)));
window.addEventListener('popstate', () => {
  dismissModal();
  goTab(location.hash.slice(1) || 'list', false);
});
function ask(title, message, label = '确认', danger = false) {
  const d = byId('confirm-dialog');
  if (d.open) return Promise.resolve(false);
  byId('confirm-title').textContent = title;
  byId('confirm-body').textContent = message;
  byId('confirm-ok').textContent = label;
  byId('confirm-ok').className = 'btn ' + (danger ? 'btn-danger' : 'btn-primary');
  d.returnValue = '';
  d.showModal();
  return new Promise((resolve) =>
    d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true })
  );
}
function openAdd() {
  byId('update-status').className = 'status-msg';
  byId('add-subscription-section').classList.add('show');
}
function closeAdd() {
  byId('add-subscription-section').classList.remove('show');
  byId('add-form').reset();
  delete byId('update-dns').dataset.edited;
  delete byId('update-mode').dataset.edited;
  changeSourceMode('update');
  changeUserAgentMode('update');
}
// A save can finish after more typing, or after the same item has been reopened.
// Track only an opaque marker, never a copy of a URL or a credential.
const modalSaves = new WeakMap();
function trackModalSave(id) {
  const panel = byId(id);
  const marker = {};
  modalSaves.set(panel, marker);
  return () => panel.classList.contains('show') && modalSaves.get(panel) === marker;
}
function bindModalEvents(panel) {
  // When a selection ends outside an input, the browser can target the click
  // at the common ancestor of the press and release (the backdrop itself).
  let down = null;
  let released = false;
  function resetPointer() {
    down = null;
    released = false;
  }
  panel.addEventListener('pointerdown', (e) => {
    resetPointer();
    if (e.isPrimary && e.button === 0 && e.target === panel) down = e.pointerId;
  }, true);
  panel.addEventListener('pointerup', (e) => {
    // Touch may implicitly capture the pointer, so check the physical endpoint too.
    released = down === e.pointerId && e.target === panel &&
      document.elementFromPoint(e.clientX, e.clientY) === panel;
  }, true);
  panel.addEventListener('pointercancel', resetPointer, true);
  panel.addEventListener('click', (e) => {
    const outside = released && e.target === panel;
    resetPointer();
    if (outside) dismissModal(panel);
  });
  function invalidateSave() {
    if (modalSaves.delete(panel)) panel.querySelector('.status-msg')?.classList.remove('show');
  }
  panel.addEventListener('input', invalidateSave);
  panel.addEventListener('change', (e) => {
    // Blur can commit a text edit made before the save was submitted.
    if (e.target.matches('select,input[type=file]')) invalidateSave();
  });
  return () => {
    resetPointer();
    modalSaves.delete(panel);
  };
}
function dismissModal(panel = document.querySelector('.modal-overlay.show')) {
  if (!panel) return;
  if (panel.id === 'llm-view-modal') return closeLlmView();
  if (panel.id === 'llm-modal') return closeLlmModal();
  if (panel.id === 'llm-add-panel') return closeLlmAdd();
  if (panel.id === 'edit-modal') return closeEditModal();
  if (panel.id === 'add-subscription-section') return closeAdd();
  if (panel.id === 'backup-picker-modal') return closeBackupPicker();
  if (panel.id === 'manual-copy') byId('copy-text').value = '';
  if (panel.id === 'shadowrocket-qr') clearShadowrocketQr();
  if (panel.id === 'dns-recovery') panel.dataset.slug = '';
  if (panel.id === 'find-modal') {
    byId('find-value').value = '';
    byId('find-results').replaceChildren();
  }
  if (panel.id === 'meta-modal') byId('meta-content').textContent = '';
  if (panel.id === 'edge-modal' && typeof closeEdgeModal === 'function') return closeEdgeModal();
  panel.classList.remove('show');
}
const focusable =
  'input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea,button:not([disabled]),[href],summary';
// The keyboard can resize the layout or just pan and shrink its visible area.
// Only reserve the part that still overlaps the fixed overlay.
const smallScreen = window.matchMedia('(max-width: 760px), (pointer: coarse)');
const viewport = window.visualViewport;
let sheetFrame = 0;
let revealField = false;
const staticSheets = new Set(['edge-modal', 'shadowrocket-qr', 'dns-recovery', 'meta-modal', 'llm-view-modal', 'backup-picker-modal']);
function sizeSheet(reveal = false) {
  revealField ||= reveal;
  if (sheetFrame) return;
  sheetFrame = requestAnimationFrame(() => {
    sheetFrame = 0;
    const adjust = revealField;
    revealField = false;
    const panel = document.querySelector('.modal-overlay.show');
    if (!panel || !smallScreen.matches || staticSheets.has(panel.id)) return;
    const top = Math.max(0, viewport?.offsetTop ?? 0);
    const bottom = viewport ? Math.max(0, panel.clientHeight - top - viewport.height) : 0;
    const nextTop = top + 'px';
    const nextBottom = bottom + 'px';
    if (panel.style.getPropertyValue?.('--sheet-top') !== nextTop) panel.style.setProperty('--sheet-top', nextTop);
    if (panel.style.getPropertyValue?.('--sheet-bottom') !== nextBottom) panel.style.setProperty('--sheet-bottom', nextBottom);
    const field = document.activeElement;
    if (!adjust || !panel.contains(field) || !field.matches('input,textarea,select')) return;
    const sheet = panel.querySelector('.sheet-body') || panel.querySelector('.modal');
    const bounds = sheet.getBoundingClientRect();
    const rect = field.getBoundingClientRect();
    const visibleBottom = viewport ? Math.min(bounds.bottom, top + viewport.height) : bounds.bottom;
    const padding = Math.min(36, Math.max(0, (visibleBottom - bounds.top - rect.height) / 2));
    if (rect.bottom > visibleBottom - padding) sheet.scrollTop += rect.bottom - visibleBottom + padding;
    else if (rect.top < bounds.top + padding) sheet.scrollTop -= bounds.top + padding - rect.top;
  });
}
window.addEventListener('resize', () => sizeSheet(true));
viewport?.addEventListener('resize', () => sizeSheet(true));
viewport?.addEventListener('scroll', () => sizeSheet());
smallScreen.addEventListener('change', () => sizeSheet(true));
document.querySelectorAll('.modal-overlay').forEach((panel) => {
  const node = panel.querySelector('.modal');
  const title = node.querySelector('h3,.section-title,h2');
  if (title) {
    title.id ||= panel.id + '-title';
    node.setAttribute('aria-labelledby', title.id);
  }
  node.setAttribute('role', 'dialog');
  node.setAttribute('aria-modal', 'true');
  node.tabIndex = -1;
  node.addEventListener('focusin', () => sizeSheet(true));
  const resetModal = bindModalEvents(panel);
  let previous;
  new MutationObserver(() => {
    resetModal();
    if (panel.classList.contains('show')) {
      previous = document.activeElement;
      const target =
        [...node.querySelectorAll('input:not([disabled]),textarea,select')].find(
          (x) => x.getClientRects().length
        ) || node.querySelector('button');
      node.scrollTop = 0;
      const body = node.querySelector('.sheet-body');
      if (body) body.scrollTop = 0;
      const deferKeyboard =
        panel.id === 'edge-modal' ||
        (smallScreen.matches &&
          ['add-subscription-section', 'edit-modal', 'llm-add-panel', 'llm-modal'].includes(panel.id));
      (deferKeyboard ? node : target)?.focus({ preventScroll: true });
      if (panel.id === 'manual-copy') byId('copy-text').select();
      sizeSheet(true);
    } else if (previous && previous.isConnected) previous.focus({ preventScroll: true });
  }).observe(panel, { attributes: true, attributeFilter: ['class'] });
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || byId('confirm-dialog').open) return;
  if (e.key === 'Escape') {
    if (!byId('sub-menu').hidden) {
      closeMenu(true);
      return;
    }
    dismissModal();
    return;
  }
  if (e.key !== 'Tab') return;
  const panel = document.querySelector('.modal-overlay.show');
  if (!panel) return;
  const el = [...panel.querySelectorAll(focusable)].filter((x) => x.getClientRects().length);
  if (!el.length) return;
  if (
    e.shiftKey &&
    (document.activeElement === el[0] || document.activeElement === panel.querySelector('.modal'))
  ) {
    e.preventDefault();
    el.at(-1).focus();
  } else if (!e.shiftKey && document.activeElement === el.at(-1)) {
    e.preventDefault();
    el[0].focus();
  }
});
let toastTimer;
function showToast(msg, tone = '') {
  clearTimeout(toastTimer);
  byId('toast').dataset.tone = tone;
  byId('toast').textContent = msg;
  toastTimer = setTimeout(() => (byId('toast').textContent = ''), 3400);
}

const pending = new Set();
function fmtTime(value) {
  const date = new Date(value);
  if (!value || isNaN(date)) return ['—', ''];
  const pad = (v) => String(v).padStart(2, '0');
  const day = pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  return [
    (date.getFullYear() === new Date().getFullYear() ? '' : date.getFullYear() + '-') + day,
    pad(date.getHours()) + ':' + pad(date.getMinutes()),
  ];
}
let renderedDay = '';
function renderProviders(providers) {
  // Reconciliation can return newer source settings with identical visible
  // cells. Keep the new data for edit/update without replacing the table.
  const today = new Date().toDateString();
  const unchanged = today === renderedDay && providers.length > 0 &&
    providers.length === cachedProviders.length && providers.every((p, i) => {
      const old = cachedProviders[i];
      return p.slug === old.slug && p.name === old.name && p.nodeCount === old.nodeCount &&
        JSON.stringify(p.delivery) === JSON.stringify(old.delivery) &&
        !!p.sourceUrl === !!old.sourceUrl && p.latestVersion?.updatedAt === old.latestVersion?.updatedAt;
    });
  cachedProviders = providers;
  if (unchanged) return;
  renderedDay = today;
  populateSlugDropdowns(providers);
  renderSubscriptionRows();
}
function localDate(value) {
  if (!value || isNaN(Date.parse(value))) return '—';
  const [d, t] = fmtTime(value),
    when = new Date(value),
    today = new Date(),
    yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const day =
    when.toDateString() === today.toDateString()
      ? '今天'
      : when.toDateString() === yesterday.toDateString()
        ? '昨天'
        : d.replaceAll('-', '/');
  return day + ' <span>' + t + '</span>';
}
function rememberRow() {
  const focused = document.activeElement,
    slug = focused.closest('[data-provider-slug]')?.dataset.providerSlug;
  if (!slug) return () => {};
  const control = focused.dataset.sub;
  return () => {
    if (currentTab !== 'list' || focused.isConnected) return;
    const row = document.querySelector('[data-provider-slug="' + CSS.escape(slug) + '"]');
    const alt = row?.querySelector('[data-sub=update]:enabled') || row?.querySelector('[data-sub=copy]');
    const original = control
      ? row?.querySelector('[data-sub="' + control + '"]:enabled')
      : row?.querySelector('.dismiss');
    (original || alt)?.focus({ preventScroll: true });
  };
}

// Derive the folder tint from the identifier so it follows the row when sorted.
function folderTone(slug) {
  let hash = 0;
  for (const ch of slug) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % 8;
}

function isEdgeMainManaged(provider) {
  return Boolean(byId('edge-modal') && provider?.slug === 'main' && !provider?.sourceUrl);
}

function updateLabel(provider, busy) {
  if (busy) return '更新中';
  if (isEdgeMainManaged(provider)) return '更新';
  return provider?.sourceUrl ? '更新' : '上传更新';
}
function nodeCell(p, busy) {
  const d = p.delivery;
  const details = ['版本节点 ' + (p.nodeCount ?? '—')];
  let badge = '';
  if (d) {
    const failure = d.code === 'MISSING_DEPENDENCY' ? '缺少关联订阅' : d.diagnostics?.kind ? '解析异常' : '分发生成失败';
    const state = { ready: '就绪', empty: '无可导出节点', failed: failure, pending: '待构建' }[d.status];
    details.push(state);
    if (d.providerNodeCount != null) details.push('实时 ' + d.providerNodeCount);
    if (d.exportedCount != null) details.push('SR ' + d.exportedCount, '跳过 ' + d.skippedCount);
    if (d.updatedAt) details.push(new Date(d.updatedAt).toLocaleString());
    if (d.status === 'failed' && d.diagnostics?.kind && d.code !== 'MISSING_DEPENDENCY') {
      badge = '<button class="delivery" data-sub="recovery" aria-haspopup="dialog"' +
        (busy ? ' disabled' : '') + '>解析异常</button>';
    } else if (d.status === 'failed' || d.status === 'empty' || d.status === 'pending') {
      badge = '<span class="delivery">' + state + '</span>';
    } else if (d.skippedCount > 0 || (d.providerNodeCount != null && d.providerNodeCount !== p.nodeCount)) {
      badge = '<span class="delivery">SR ' + esc(d.exportedCount ?? '—') + '</span>';
    }
  }
  return '<td class="node-cell" title="' + esc(details.join(' · ')) + '"><span>' +
    esc(d?.providerNodeCount ?? p.nodeCount ?? '—') + '<span class="brief"> 节点</span></span>' + badge + '</td>';
}
function renderSubscriptionRows() {
  closeMenu();
  cancelProviderDrag();
  const rows = byId('providers-list');
  if (!cachedProviders.length) {
    rows.innerHTML =
      '<div class="empty"><span class="folder">' + icon('folder', 26) + '</span><strong>还没有订阅</strong><button class="btn btn-primary" onclick="openAdd()">添加第一个订阅</button></div>';
    return;
  }
  const restoreFocus = rememberRow();
  const sortable = cachedProviders.length > 1;
  const rowsHtml = cachedProviders
    .map((p) => {
      const slug = esc(p.slug),
        name = esc(p.name || p.slug);
      const busy = pending.has(p.slug);
      const updated = p.latestVersion?.updatedAt;
      const grip = sortable
        ? '<span class="grip" title="拖动排序">' + icon('grip-vertical', 15) + '</span>'
        : '';
      const action = updateLabel(p, busy);
      return (
        '<tr data-provider-slug="' +
        slug +
        '">' +
        '<td class="name-cell">' +
        grip +
        '<span class="folder tone-' + folderTone(p.slug) + '">' + icon('folder', 23) + '</span><b>' +
        name +
        '</b></td>' +
        '<td class="slug-cell" dir="ltr">' +
        slug +
        '</td>' +
        nodeCell(p, busy) +
        '<td class="time-cell"><time title="' +
        esc(updated ? new Date(updated).toLocaleString() : '尚未更新') +
        '">' +
        localDate(updated) +
        '</time></td>' +
        '<td class="action-cell"><div class="row-tools">' +
        '<button class="row-main" data-sub="copy" aria-label="复制链接或下载配置，' +
        name +
        '" aria-expanded="false" aria-controls="sub-menu">复制链接' +
        icon('chevron-down', 15) +
        '</button>' +
        '<button data-sub="update" ' +
        (busy ? 'disabled' : '') +
        '>' +
        action +
        '</button>' +
        '<button data-sub="edit" ' +
        (busy ? 'disabled' : '') +
        '>编辑</button>' +
        '<button class="row-icon" data-sub="more" title="更多操作" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" aria-controls="sub-menu" aria-expanded="false" aria-label="' +
        name +
        ' 更多操作">' +
        icon('ellipsis', 20) +
        '</button>' +
        '</div></td><td class="feedback"></td></tr>'
      );
    })
    .join('');
  rows.innerHTML =
    '<table class="register" aria-label="我的订阅"><thead><tr><th>订阅名称</th><th>固定标识</th><th>节点数</th><th>最近更新</th><th><div class="purpose"><span>订阅链接</span><span>操作</span></div></th></tr></thead><tbody>' +
    rowsHtml +
    '</tbody></table>';
  if (sortable) bindProviderSorting();
  renderActivityNotice();
  restoreFocus();
}
let trigger = null,
  triggerY = 0;
const subMenu = byId('sub-menu');
function closeMenu(restore = false) {
  subMenu.hidden = true;
  if (trigger) {
    trigger.setAttribute('aria-expanded', 'false');
    if (restore) trigger.focus({ preventScroll: true });
  }
  trigger = null;
}
function openMenu(btn, slug, links) {
  if (trigger === btn) return closeMenu(true);
  closeMenu();
  trigger = btn;
  btn.setAttribute('aria-expanded', 'true');
  subMenu.setAttribute('aria-label', links ? '复制链接或下载配置' : '更多操作');
  const provider =
    typeof cachedProviders !== 'undefined'
      ? cachedProviders.find((p) => p.slug === slug)
      : null;
  const showRefreshDns =
    slug !== 'main' &&
    (provider?.dnsMode === 'required' ||
      (provider?.dnsMode == null && slug === 'imm'));
  const options = links
    ? [
        ['copy', 'copy', 'Clash'],
        ['shadowrocket', 'copy', 'Shadowrocket · 小火箭'],
        ['provider', 'copy', 'Provider 节点链接'],
        ['shadowrocket-qr', 'qr', '扫码导入'],
        ['download', 'download', '下载完整配置'],
      ]
    : [
        ...(typeof byId === 'function' && byId('edge-modal') && slug === 'main'
          ? [['edge-optimize', 'sliders', '节点优选']]
          : []),
        ['history', 'history', '历史版本'],
        ...(showRefreshDns
          ? [['refresh-dns', 'refresh-cw', '刷新解析 IP']]
          : []),
        ...(pending.has(slug) ? [] : [['delete', 'trash-2', '移除订阅']]),
      ];
  subMenu.innerHTML = options
    .map(
      ([key, glyph, label]) =>
        (key === 'delete' ? '<hr>' : '') +
        '<button ' + (key === 'refresh-dns' && pending.has(slug) ? 'disabled ' : '') + 'data-action="' +
        key +
        '" class="' +
        (key === 'delete' ? 'danger' : '') +
        '">' +
        icon(glyph, links ? 18 : 16) +
        '<span>' +
        label +
        '</span></button>'
    )
    .join('');
  subMenu.classList.toggle('client-options', links);
  subMenu.hidden = false;
  const r = btn.getBoundingClientRect(),
    h = subMenu.offsetHeight,
    w = subMenu.offsetWidth;
  triggerY = r.top;
  const rawLeft = links && innerWidth <= 760 ? r.left : r.right - w;
  const x = Math.round(Math.max(12, Math.min(innerWidth - w - 12, rawLeft)));
  const y = Math.round(
    Math.max(
      8,
      Math.min(innerHeight - h - 8, r.bottom + h + 8 > innerHeight - 8 ? r.top - h - 7 : r.bottom + 7)
    )
  );
  subMenu.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
  subMenu.dataset.slug = slug;
  // Opening the chooser must not preselect a client.
  subMenu.focus({ preventScroll: true });
}
document.addEventListener('click', (e) => {
  if (!trigger || e.target.closest('#sub-menu') || trigger.contains(e.target)) return;
  closeMenu();
});
window.addEventListener('resize', () => closeMenu());
document.addEventListener(
  'scroll',
  (e) => {
    if (trigger && e.target !== subMenu && Math.abs(trigger.getBoundingClientRect().top - triggerY) > 1)
      closeMenu();
  },
  true
);
subMenu.addEventListener('focusout', (e) => {
  if (e.relatedTarget && !subMenu.contains(e.relatedTarget) && trigger !== e.relatedTarget) closeMenu();
});
subMenu.addEventListener('keydown', (e) => {
  const buttons = [...subMenu.querySelectorAll('button:not(:disabled)')];
  const current = buttons.indexOf(document.activeElement);
  const last = buttons.length - 1;
  if (e.key === 'Tab') {
    if (e.shiftKey && current <= 0) {
      e.preventDefault();
      closeMenu(true);
    } else if (!e.shiftKey && current === last) {
      // Continue tabbing from the original row, not the end of the document.
      closeMenu(true);
    }
    return;
  }
  const keys = {
    Home: 0,
    End: last,
    ArrowUp: current <= 0 ? last : current - 1,
    ArrowDown: (current + 1) % buttons.length,
  };
  if (!Object.hasOwn(keys, e.key)) return;
  e.preventDefault();
  buttons[keys[e.key]].focus();
});
byId('providers-list').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-sub]');
  if (!btn) return;
  const slug = btn.closest('tr').dataset.providerSlug;
  if (btn.dataset.sub === 'update') return quickUpdate(slug);
  if (btn.dataset.sub === 'edit') return openEditModal(slug);
  if (btn.dataset.sub === 'recovery') return openDnsRecovery(slug);
  openMenu(btn, slug, btn.dataset.sub === 'copy');
});
subMenu.addEventListener('click', (e) => {
  const key = e.target.closest('button')?.dataset.action;
  if (!key) return;
  const slug = subMenu.dataset.slug;
  closeMenu(true);
  if (['copy', 'shadowrocket', 'provider', 'download'].includes(key)) return exportLink(slug, key);
  if (key === 'shadowrocket-qr') return openShadowrocketQr(slug);
  if (key === 'edge-optimize' && typeof openEdgeModal === 'function') return openEdgeModal();
  if (key === 'refresh-dns') return refreshDns(slug);
  if (key === 'history') {
    backToRow = { slug, y: scrollY };
    byId('history-slug').value = slug;
    byId('history-type').value = 'all';
    historyLoaded = false;
    goTab('history');
    return;
  }
  if (key === 'delete') return deleteProvider(slug);
});
let qrSession = null;
function clearShadowrocketQr() {
  qrSession = null;
  for (const id of ['qr-name', 'qr-image', 'qr-summary']) byId(id).textContent = '';
  byId('qr-copy').disabled = true;
  byId('qr-plain').checked = false;
  byId('qr-manual').hidden = true;
  byId('qr-manual').value = '';
}
function qrDeliverySummary(delivery) {
  if (!delivery || delivery.status === 'pending') return '暂无导出统计，可在更多操作中刷新解析 IP。';
  if (delivery.status === 'failed') return '订阅暂不可用，请刷新解析 IP 或检查依赖。';
  const labels = {
    unsupported_type: '不支持的协议', unsupported_transport: '不支持的传输',
    unsupported_plugin: '不支持的插件', unsupported_feature: '不支持的配置',
    unsupported_port_hopping: '不支持端口跳跃', unsupported_tuic_v4: '不支持 TUIC v4',
    invalid_server: '服务器地址无效', unresolved_hosts: '主机映射失败',
    invalid_port: '端口无效', invalid_uuid: 'UUID 无效', invalid_credentials: '凭据无效',
    invalid_password: '密码无效', invalid_reality: 'Reality 配置无效',
    invalid_sni: 'SNI 无效', invalid_alpn: 'ALPN 无效', invalid_option: '参数无效',
    invalid_fingerprint: '指纹无效', invalid_obfs: '混淆配置无效', invalid_cipher: '加密方式无效',
    invalid_alter_id: 'alterId 无效', invalid_flow: '流控参数无效',
    invalid_encoding: '编码无效', invalid_name: '节点名称无效',
  };
  const reasons = Object.entries(delivery.skippedReasons || {})
    .map(([reason, count]) => (Object.hasOwn(labels, reason) ? labels[reason] : reason) + ' ' + count);
  const totals = '可导出 ' + delivery.exportedCount + ' 个 · 跳过 ' + delivery.skippedCount + ' 个';
  return totals + (reasons.length ? '\n' + reasons.join('、') : '');
}
async function openShadowrocketQr(slug) {
  if (!loggedIn) return;
  clearShadowrocketQr();
  const provider = cachedProviders.find(p => p.slug === slug);
  const name = provider?.name || slug;
  const ticket = qrSession = { name, delivery: provider?.delivery, links: null };
  byId('qr-name').textContent = name;
  selectQr('sr');
  byId('shadowrocket-qr').classList.add('show');
  const res = await api('/api/providers/' + encodeURIComponent(slug) + '/links');
  // The user may have dismissed the sheet or signed out during the request.
  if (!loggedIn || qrSession !== ticket) return;
  ticket.links = res.ok ? { configUrl: res.data?.configUrl, shadowrocketUrl: res.data?.shadowrocketUrl } : {};
  renderQr();
}
function selectQr(client) {
  if (!qrSession) return;
  qrSession.client = client;
  byId('qr-sr').setAttribute('aria-pressed', String(client === 'sr'));
  byId('qr-clash').setAttribute('aria-pressed', String(client === 'clash'));
  byId('qr-link-option').hidden = client !== 'clash';
  byId('qr-plain').checked = false;
  renderQr();
}
function renderQr() {
  if (!qrSession) return;
  const { client, links, name, delivery } = qrSession;
  const clash = client === 'clash';
  const url = clash ? links?.configUrl : links?.shadowrocketUrl;
  const image = byId('qr-image');
  qrSession.url = url;
  byId('qr-manual').value = '';
  byId('qr-manual').hidden = true;
  byId('qr-copy').disabled = !url;
  const provider = delivery?.providerNodeCount;
  const summary = clash
    ? (provider == null ? 'Clash 完整配置' : '实时 Provider ' + provider + ' 个节点') +
      '\nSlClash 2.3.0 起可直接扫码添加'
    : qrDeliverySummary(delivery);
  byId('qr-summary').textContent = summary + (delivery?.updatedAt
    ? '\n分发更新于 ' + new Date(delivery.updatedAt).toLocaleString() : '');
  if (!links) {
    image.textContent = '正在生成二维码…';
    return;
  }
  if (!url) {
    image.textContent = '获取链接失败，请关闭后重试。';
    return;
  }
  try {
    const payload = clash
      ? (byId('qr-plain').checked ? url : localQr.clashImportUrl(url, name))
      : localQr.shadowrocketImportUrl(url, name);
    image.innerHTML = localQr.qrSvg(payload);
  } catch {
    image.textContent = '无法生成二维码，请直接复制订阅链接。';
  }
}
async function copyQrLink() {
  const ticket = qrSession;
  if (!ticket?.url || !loggedIn) return;
  const url = ticket.url;
  try {
    await navigator.clipboard.writeText(url);
    if (ticket === qrSession && ticket.url === url) showToast('订阅链接已复制');
  } catch {
    if (ticket !== qrSession || ticket.url !== url) return;
    const text = byId('qr-manual');
    text.value = ticket.url;
    text.hidden = false;
    text.focus();
    text.select();
  }
}
function openDnsRecovery(slug, diagnostics) {
  const provider = cachedProviders.find(p => p.slug === slug);
  const d = diagnostics ?? provider?.delivery?.diagnostics ?? {};
  const reasons = {
    timeout: '解析超时', network: '无法连接解析服务', empty: '解析结果为空',
    no_public_ipv4: '没有可用的公网 IPv4', budget_exceeded: '超出本次解析限额',
    missing_endpoint: '未配置可用的专用 DoH',
  };
  const panel = byId('dns-recovery');
  panel.dataset.slug = slug;
  byId('dns-name').textContent = provider?.name || slug;
  const empty = provider?.delivery?.status === 'empty';
  byId('dns-kind').textContent = Object.hasOwn(reasons, d.kind)
    ? reasons[d.kind] : empty ? '无可导出的 SR 节点' : '分发未就绪';
  const count = n => Number.isSafeInteger(n) && n >= 0 ? String(n) : '—';
  byId('dns-count').textContent = count(d.failedDomains) + ' / ' + count(d.totalDomains);
  const date = s => typeof s === 'string' && Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString() : '暂无记录';
  byId('dns-upstream').textContent = date(d.upstreamUpdatedAt || provider?.latestVersion?.updatedAt);
  byId('dns-last').textContent = date(d.lastResolvedAt || provider?.delivery?.lastResolvedAt);
  const hint = d.suspectStaleUpstream
    ? '上游配置可能已失效，请重新更新订阅'
    : d.kind === 'missing_endpoint' ? '请检查上游配置中是否提供专用 DoH。'
    : empty ? '可在扫码导入中查看节点跳过原因。' : '请稍后重试解析，或重新更新订阅。';
  byId('dns-hint').textContent = (slug === 'main' ? '聚合订阅请先检查异常的子订阅。' : '') + hint;
  panel.classList.add('show');
}
function recoverDns(action) {
  const panel = byId('dns-recovery');
  const slug = panel.dataset.slug;
  if (!slug || !loggedIn) return;
  dismissModal(panel);
  return action === 'update' ? quickUpdate(slug) : refreshDns(slug);
}
async function refreshDns(slug) {
  if (!loggedIn || pending.has(slug)) return;
  const generation = sessionGeneration;
  pending.add(slug);
  setRowBusy(slug, true);
  try {
    const res = await api('/api/providers/' + encodeURIComponent(slug) + '/refresh-dns', { method: 'POST' });
    if (!loggedIn || generation !== sessionGeneration) return;
    await loadProviders({ silent: true });
    if (!loggedIn || generation !== sessionGeneration) return;
    const outcome = res.data?.outcome;
    if (outcome === 'partial' && res.data.mainConfigFailed) showToast('解析 IP 已刷新，主配置未同步' + (res.data.main?.status==='failed'?'，main 聚合异常':''), 'warn');
    else if (outcome === 'partial') showToast('子订阅已刷新，main 聚合异常', 'warn');
    else if (outcome === 'ok' || (!outcome && res.ok)) showToast('解析 IP 已刷新', 'ok');
    else if (outcome === 'failed' && res.data.diagnostics?.kind && !document.querySelector('.modal-overlay.show') && !byId('confirm-dialog').open)
      openDnsRecovery(slug, res.data.diagnostics);
    else showToast(res.error?.message || '刷新解析 IP 失败，请查看订阅状态', 'error');
  } finally {
    if (generation === sessionGeneration) {
      pending.delete(slug);
      setRowBusy(slug, false);
    }
  }
}
async function exportLink(slug, kind) {
  const generation = sessionGeneration;
  const active = () => loggedIn && generation === sessionGeneration;
  const linkPromise = api('/api/providers/' + encodeURIComponent(slug) + '/links').then((res) => {
    const value = kind === 'shadowrocket'
      ? res.data?.shadowrocketUrl
      : kind === 'provider' ? res.data?.providerUrl : res.data?.configUrl;
    if (!active() || !res.ok || !value) throw Error('获取链接失败');
    return value;
  });
  try {
    const title =
      kind === 'shadowrocket'
        ? '小火箭节点订阅链接'
        : kind === 'provider'
          ? 'Clash 节点链接（Provider）'
          : 'Clash 完整配置链接';
    if (kind === 'download') {
      const path = new globalThis.URL(await linkPromise).pathname;
      if (!path.startsWith('/config/' + slug + '/')) throw Error('配置地址无效');
      const response = await fetch(path, {
        redirect: 'error',
        cache: 'no-store',
        signal: sessionRequests.signal,
      });
      if (!response.ok) throw Error('下载失败');
      const file = await response.blob();
      if (!loggedIn || generation !== sessionGeneration) return;
      downloadBlob(file, slug + '.yaml');
      showToast('已开始下载完整配置');
      return;
    }
    try {
      // Keep the clipboard write in the original tap on iOS, even with a slow links API.
      if (typeof ClipboardItem === 'function' && navigator.clipboard?.write) {
        const data = linkPromise.then((value) => new Blob([value], { type: 'text/plain' }));
        data.catch(() => {});
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': data })]);
      } else {
        const value = await linkPromise;
        await navigator.clipboard.writeText(value);
      }
      if (active()) showToast(title + '已复制');
    } catch {
      const value = await linkPromise;
      if (!active()) return;
      byId('manual-copy').querySelector('h3').textContent = title;
      byId('copy-text').value = value;
      byId('manual-copy').classList.add('show');
    }
  } catch {
    if (active()) showToast(kind === 'download' ? '下载失败，请稍后重试' : '获取链接失败，请稍后重试');
  }
}
// Starting or finishing an operation only changes row controls. Preserve
// unrelated rows, selection and focus until the provider data actually changes.
function setRowBusy(slug, busy) {
  if (subMenu.dataset.slug === slug) {
    const item = subMenu.querySelector('[data-action="refresh-dns"]');
    if (item) item.disabled = busy;
  }
  const row = document.querySelector('[data-provider-slug="' + CSS.escape(slug) + '"]');
  if (!row) return;
  const update = row.querySelector('[data-sub="update"]');
  const edit = row.querySelector('[data-sub="edit"]');
  const recovery = row.querySelector('[data-sub="recovery"]');
  if (busy && [update, edit, recovery].includes(document.activeElement))
    row.querySelector('[data-sub="copy"]').focus({ preventScroll: true });
  if (recovery) recovery.disabled = busy;
  update.disabled = edit.disabled = busy;
  update.textContent = updateLabel(cachedProviders.find(p => p.slug === slug), busy);
}
async function runUpdate(prefix, slug, name, url, userAgent, fetchMode, dnsMode) {
  if (pending.has(slug)) return showToast('此订阅正在更新，请稍候');
  const isAdd = prefix === 'update',
    isQuick = prefix === 'quick' || prefix === 'batch';
  const status = byId(prefix + '-status'),
    button = byId(prefix + '-save');
  const generation = sessionGeneration;
  if (!isQuick && fetchMode === 'upload' && !byId(prefix + '-file').files[0]?.size) {
    showStatus(status, false, '请选择非空的订阅文件');
    return;
  }
  const current = isQuick ? null : trackModalSave(isAdd ? 'add-subscription-section' : 'edit-modal');
  const existing = cachedProviders.find(p => p.slug === slug);
  const expected = prefix === 'edit' ? editingBaseline : {
    revision: existing?.sourceRevision,
    version: existing?.latestVersion?.versionId,
    mode: existing ? existing.fetchMode || 'auto' : undefined,
  };
  if (isAdd && existing) {
    const routeChange = expected.mode === 'relay' && fetchMode !== 'relay' && fetchMode !== 'upload';
    const message = routeChange
      ? '原订阅仅通过私有中继获取。继续后将改用其他出口访问订阅地址，并沿用已有固定链接。'
      : '将更新同一条订阅并继续沿用已有固定链接。是否继续？';
    if (!await ask('标识已存在', message, routeChange ? '切换出口并更新' : '继续更新', routeChange)) return;
  }
  if (!loggedIn || generation !== sessionGeneration || pending.has(slug) || (current && !current())) return;
  pending.add(slug);
  const id = startUpdate(slug, name, fetchMode);
  if (button) button.disabled = true;
  if (status) showStatus(status, true, '正在获取并校验订阅，请稍候…');
  setRowBusy(slug, true);
  try {
    const res = await publishSubscription(prefix, slug, name, url, userAgent, fetchMode, dnsMode, expected);
    if (!loggedIn || generation !== sessionGeneration) return;
    const outcome = finishUpdate(id, res);
    if (!res.ok || !res.data) {
      if (status && current?.())
        showStatus(status, false, res.error?.code === 'UPDATE_FAILED'
          ? updateFailure(res.error.message) || '请检查历史版本后重试'
          : activityText(res.error?.message || '更新失败，请检查来源后重试'));
      return outcome;
    }
    if (current?.()) {
      if (isAdd) closeAdd();
      else closeEditModal();
    }
    const d = res.data;
    invalidateSecondaryViews();
    upsertProviderLocal({
      slug,
      name,
      latestVersion: { versionId: d.versionId, sha256: d.sha256, updatedAt: d.updatedAt },
      nodeCount: d.nodeCount,
      sourceHost: d.sourceHost,
      ...(d.settingsSaved === false ? {} : {
        sourceRevision: d.sourceRevision,
        fetchMode: d.fetchMode,
        dnsMode: d.dnsMode,
        ...(fetchMode === 'upload' ? {} : { sourceUrl: url, userAgent }),
      }),
    });
    if (prefix !== 'batch') {
      loadProviders({ silent: true });
      if (currentTab === 'history') loadHistory({ silent: true });
    }
    return outcome;
  } finally {
    if (loggedIn && generation === sessionGeneration) {
      if (button) button.disabled = false;
      pending.delete(slug);
      setRowBusy(slug, false);
    }
  }
}
async function quickUpdateMainViaEdge(p) {
  const slug = p.slug;
  if (pending.has(slug)) {
    showToast('主配置正在更新，请稍候');
    return 'skipped';
  }
  const generation = sessionGeneration;
  const active = () => loggedIn && generation === sessionGeneration;
  const startedAt = Date.now();
  pending.add(slug);
  setRowBusy(slug, true);
  const activity = startUpdate(slug, p.name || slug, 'edge');
  let outcome = 'failure';
  try {
    const startRes = await api('/api/edge/jobs', {
      method: 'POST',
      body: JSON.stringify({ action: 'sync-main' }),
    });
    if (!active()) return 'failure';
    if (!startRes?.ok || !startRes.job?.id) {
      const msg = startRes?.error?.message || '主配置未更新：无法启动路由器更新任务';
      finishUpdate(activity, { ok: false, error: { message: msg } });
      showToast(msg, 'error');
      return 'failure';
    }
    const jobId = startRes.job.id;
    let finalJob = startRes.job;
    const deadline = Date.now() + 90_000;
    while (active() && finalJob?.status === 'running' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      if (!active()) return 'failure';
      const st = await api('/api/edge/status');
      if (!active()) return 'failure';
      if (st?.ok && st.job && st.job.id === jobId) {
        finalJob = st.job;
      } else if (!st?.ok) {
        finalJob = {
          status: 'failed',
          message: st?.error?.message || '主配置未更新：查询路由器状态失败',
        };
        break;
      }
    }
    if (!active()) return 'failure';
    if (typeof edgeLoaded !== 'undefined') edgeLoaded = false;
    if (finalJob?.status === 'succeeded') {
      outcome = 'success';
      invalidateSecondaryViews();
      await loadProviders({ silent: true });
      if (!active()) return outcome;
      const latest = cachedProviders.find((item) => item.slug === slug);
      finishUpdate(activity, {
        ok: true,
        data: {
          fetchMethod: 'edge',
          elapsedMs: Date.now() - startedAt,
          nodeCount: latest?.nodeCount ?? p.nodeCount,
          isNew: true,
        },
      });
      if (currentTab === 'history') loadHistory({ silent: true });
      showToast('主配置已更新并完成验收', 'ok');
      return outcome;
    }
    const reason =
      finalJob?.status === 'running'
        ? '主配置仍在路由器后台处理，请在 main 更多操作中打开「节点优选」查看进度'
        : '主配置未更新：' + (finalJob?.message || '校验未通过，请在 main 更多操作中打开「节点优选」查看详情');
    finishUpdate(activity, { ok: false, error: { message: reason } });
    showToast(reason, 'error');
    return 'failure';
  } finally {
    if (active()) {
      pending.delete(slug);
      setRowBusy(slug, false);
    }
  }
}
async function quickUpdate(slug, batch = false) {
  const p = cachedProviders.find((p) => p.slug === slug);
  if (batch && !canBatchUpdate(p)) return 'skipped';
  if (!batch && isEdgeMainManaged(p)) return quickUpdateMainViaEdge(p);
  if (!p || !p.sourceUrl) return openEditModal(slug);
  return runUpdate(
    batch ? 'batch' : 'quick',
    slug,
    p.name || slug,
    p.sourceUrl,
    p.userAgent || USER_AGENT_OPTIONS[0],
    p.fetchMode || 'auto'
  );
}
let updatingAll = false;
function canBatchUpdate(p) {
  return p?.slug !== 'main' && p?.sourceUrl?.trim() && p.fetchMode !== 'upload' && !pending.has(p.slug);
}
async function updateAll() {
  if (!loggedIn || updatingAll || !providersLoaded) return;
  // Only hold identifiers. Each job uses the current source and pending state.
  const queue = cachedProviders.filter(canBatchUpdate).map(p => p.slug);
  const status = byId('update-all-status');
  if (!queue.length) {
    status.textContent = '没有可更新的在线订阅，已跳过 main、上传型和更新中的订阅。';
    return;
  }
  const generation = sessionGeneration;
  const active = () => loggedIn && generation === sessionGeneration;
  const counts = {success: 0, partial: 0, failure: 0, skipped: cachedProviders.length - queue.length};
  let next = 0, done = 0;
  const progress = () => { status.textContent = '正在更新在线订阅 · ' + done + ' / ' + queue.length; };
  async function worker() {
    while (active() && next < queue.length) {
      const slug = queue[next++];
      const result = await quickUpdate(slug, true).catch(() => 'failure');
      if (!active()) return;
      counts[result || 'failure']++;
      done++;
      progress();
    }
  }
  updatingAll = true;
  byId('update-all').disabled = true;
  progress();
  try {
    await Promise.all([worker(), worker()]);
    if (!active()) return;
    const summary = '更新结束 · 成功 ' + counts.success + ' · 部分成功 ' + counts.partial +
      ' · 失败 ' + counts.failure + ' · 跳过 ' + counts.skipped;
    status.textContent = summary;
    if (currentTab !== 'list') showToast(summary, counts.failure || counts.partial ? 'warn' : 'ok');
    // Reconcile the cascaded main and all changed sources in one request.
    if (counts.success || counts.partial) {
      loadProviders({ silent: true });
      if (currentTab === 'history') loadHistory({ silent: true });
    }
  } finally {
    if (active()) {
      updatingAll = false;
      byId('update-all').disabled = false;
    }
  }
}
function saveEdit() {
  return submitProvider('edit', editingSlug);
}
function doUpdate() {
  return submitProvider('update', byId('update-slug').value.trim());
}
function submitProvider(prefix, slug) {
  const value = (key) => byId(prefix + '-' + key).value.trim();
  const name = value('name'),
    url = value('url'),
    mode = value('mode');
  if (!name || !slug || (!url && mode !== 'upload'))
    return showStatus(
      byId(prefix + '-status'),
      false,
      prefix === 'edit' ? '请填写名称和订阅地址' : '请填写名称、标识和订阅来源'
    );
  if (prefix === 'update' && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(slug))
    return showStatus(
      byId('update-status'),
      false,
      '固定标识只能用小写字母、数字和短横线，首尾不能是短横线。'
    );
  const dnsMode = byId(prefix + '-dns').checked ? 'required' : 'off';
  return runUpdate(prefix, slug, name, url, getUserAgentValue(prefix), mode, dnsMode);
}
function swapTheme() {
  const root = document.documentElement;
  const dark = root.dataset.theme
    ? root.dataset.theme === 'dark'
    : matchMedia('(prefers-color-scheme:dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('msv-theme', root.dataset.theme); } catch {}
}
let searching = false;
let lastFindKey = '';
async function openFind() {
  lastFindKey = '';
  byId('find-value').value = '';
  byId('find-modal').classList.add('show');
  const generation = sessionGeneration;
  searching = true;
  findItems();
  await Promise.all([providersLoaded || loadProviders(), llmLoaded || loadLlmKeys({ silent: true })]);
  if (generation !== sessionGeneration) return;
  searching = false;
  if (loggedIn && byId('find-modal').classList.contains('show')) findItems();
}
function findItems() {
  const q = byId('find-value').value.trim().toLowerCase();
  const findKey = q + '|' + cachedProviders.length + '|' + llmKeys.length + '|' + (searching ? 1 : 0) + '|' + (providersLoaded ? 1 : 0) + '|' + (llmLoaded ? 1 : 0);
  if (findKey === lastFindKey) return;
  lastFindKey = findKey;
  const html = [];
  for (const [kind, list] of [
    ['list', cachedProviders],
    ['llm', llmKeys],
  ]) {
    const rows = list.filter((x) => ((x.name || '') + ' ' + x.slug).toLowerCase().includes(q));
    if (!rows.length) continue;
    html.push('<h4>' + (kind === 'list' ? '订阅' : 'API 密钥') + '</h4>');
    for (const x of rows)
      html.push(
        '<button data-type="' +
          kind +
          '" data-found="' +
          esc(x.slug) +
          '"><span class="tile">' + icon(kind === 'list' ? 'folder' : 'key', 17) + '</span><b>' +
          esc(x.name || x.slug) +
          '</b><small>' +
          esc(x.slug) +
          '</small>' +
          icon('arrow-right', 15) +
          '</button>'
      );
  }
  if (searching) html.push('<p role="status">正在查找…</p>');
  else if (!providersLoaded || !llmLoaded)
    html.push('<p role="alert" class="error">部分数据未能加载，请关闭后重试。</p>');
  byId('find-results').innerHTML = html.join('') || '<div class="empty">没有匹配的订阅或密钥</div>';
}
byId('find-results').addEventListener('click', (e) => {
  const target = e.target.closest('button');
  if (!target) return;
  const isSub = target.dataset.type === 'list';
  const id = target.dataset.found;
  dismissModal();
  goTab(target.dataset.type);
  const row = document.querySelector(
    '[data-' + (isSub ? 'provider' : 'llm') + '-slug="' + CSS.escape(id) + '"]'
  );
  row?.scrollIntoView({ block: 'center' });
  row?.classList.add('highlight');
  requestAnimationFrame(() => row?.querySelector('button:enabled')?.focus({ preventScroll: true }));
  setTimeout(() => row?.classList.remove('highlight'), 1900);
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Enter' && e.target === byId('find-value')) {
    // Focus returns to the search trigger when the dialog closes.
    // Suppress Enter's default activation so it cannot reopen the dialog.
    e.preventDefault();
    byId('find-results').querySelector('button')?.click();
    return;
  }
  if (
    e.key === '/' &&
    !e.metaKey &&
    !e.altKey &&
    !e.ctrlKey &&
    loggedIn &&
    !document.querySelector('.modal-overlay.show,dialog[open]') &&
    !e.target.closest('input,textarea,select')
  ) {
    e.preventDefault();
    openFind();
  }
});
`;

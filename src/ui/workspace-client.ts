import { pages } from "./workspace.ts";

export const workspaceScript =
  "const pages = " +
  JSON.stringify(pages) +
  ";" +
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
  document.title = pages[name] + ' · 保管库';
  byId('page-title').textContent = pages[name];
  byId('add-provider').hidden = name !== 'list';
  byId('llm-add-trigger').hidden = name !== 'llm';
  document.querySelector('.slim-filter').hidden = name !== 'list';
  document.querySelector('.return').hidden = name !== 'history';
  if (push && location.hash !== '#' + name) history.pushState({}, '', '#' + name);
  if (name === 'list' && !providersLoaded) loadProviders();
  if (name === 'history' && !historyLoaded) loadHistory();
  if (name === 'backup' && !webdavLoaded) {
    webdavLoaded = true;
    loadWebDAVConfig();
  }
  if (name === 'llm' && !llmLoaded) loadLlmKeys();
  if (name === 'activity') renderActivity();
  if (previous === 'history' && name === 'list' && backToRow) {
    window.scrollTo(0, backToRow.y);
    const target = document.querySelector(
      '[data-provider-slug="' + CSS.escape(backToRow.slug) + '"] [data-sub=more]'
    );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  } else window.scrollTo(0, 0);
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
async function requestLogout() {
  if (await ask('退出登录', '本页的更新记录会一起清空，已保存的订阅和版本不会删除。', '退出登录'))
    await doLogout();
}
let addRevision = 0;
function openAdd() {
  ++addRevision;
  byId('update-status').className = 'status-msg';
  byId('add-subscription-section').classList.add('show');
}
function closeAdd() {
  ++addRevision;
  byId('add-subscription-section').classList.remove('show');
  byId('add-form').reset();
  changeSourceMode('update');
  changeUserAgentMode('update');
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
  if (panel.id === 'find-modal') {
    byId('find-value').value = '';
    byId('find-results').replaceChildren();
  }
  if (panel.id === 'meta-modal') byId('meta-content').textContent = '';
  panel.classList.remove('show');
}
const focusable =
  'input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea,button:not([disabled]),[href],summary';
document.querySelectorAll('.modal-overlay').forEach((panel) => {
  const node = panel.querySelector('.modal');
  const title = node.querySelector('h3,.section-title,h2');
  if (title) {
    title.id ||= panel.id + '-title';
    node.setAttribute('aria-labelledby', title.id);
  }
  node.setAttribute('role', 'dialog');
  node.setAttribute('aria-modal', 'true');
  let previous;
  new MutationObserver(() => {
    if (panel.classList.contains('show')) {
      previous = document.activeElement;
      const target =
        [...node.querySelectorAll('input:not([disabled]),textarea,select')].find(
          (x) => x.getClientRects().length
        ) || node.querySelector('button');
      if (target) target.focus({ preventScroll: true });
      if (panel.id === 'manual-copy') byId('copy-text').select();
      node.scrollTop = 0;
    } else if (previous && previous.isConnected) previous.focus({ preventScroll: true });
  }).observe(panel, { attributes: true, attributeFilter: ['class'] });
  panel.addEventListener('click', (e) => {
    if (e.target === panel) dismissModal(panel);
  });
});
document.addEventListener('keydown', (e) => {
  if (byId('confirm-dialog').open) return;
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
  if (e.shiftKey && document.activeElement === el[0]) {
    e.preventDefault();
    el.at(-1).focus();
  } else if (!e.shiftKey && document.activeElement === el.at(-1)) {
    e.preventDefault();
    el[0].focus();
  }
});
let toastTimer;
function showToast(msg) {
  clearTimeout(toastTimer);
  byId('toast').textContent = msg;
  toastTimer = setTimeout(() => (byId('toast').textContent = ''), 3400);
}

const onlineModes = new Set(['auto', 'direct', 'relay', 'browser']);
const pending = new Set();
function sourceMode(p) {
  return !p.sourceUrl ? 'upload' : onlineModes.has(p.fetchMode) ? p.fetchMode : 'auto';
}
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
function renderProviders(providers) {
  closeMenu();
  populateSlugDropdowns(providers);
  filterSubscriptions();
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
    const alt = row?.querySelector('.show-log') || row?.querySelector('[data-sub=update]');
    const original = control
      ? row?.querySelector('[data-sub="' + control + '"]:enabled')
      : row?.querySelector(focused.classList.contains('dismiss') ? '.dismiss' : '.show-log');
    (original || alt)?.focus({ preventScroll: true });
  };
}

function filterSubscriptions() {
  closeMenu();
  const mode = byId('sub-filter').value;
  const items = mode ? cachedProviders.filter((p) => sourceMode(p) === mode) : cachedProviders;
  const rows = byId('providers-list');
  byId('match-count').textContent =
    (mode ? '匹配 ' + items.length + ' / ' : '共 ') + cachedProviders.length + ' 个订阅';
  if (!items.length) {
    rows.innerHTML =
      '<div class="empty">' +
      (cachedProviders.length
        ? '<strong>未找到匹配的订阅</strong><button class="btn btn-outline" onclick="clearSearch()">清除筛选</button>'
        : '<strong>还没有订阅</strong>添加订阅地址，或上传本地配置文件。<button class="btn btn-primary" onclick="openAdd()">添加第一个订阅</button>') +
      '</div>';
    return;
  }
  const restoreFocus = rememberRow();
  const sortable = !mode && items.length > 1;
  const rowsHtml = items
    .map((p) => {
      const slug = esc(p.slug),
        name = esc(p.name || p.slug),
        kind = sourceMode(p);
      const busy = pending.has(p.slug);
      const updated = p.latestVersion?.updatedAt;
      const grip = sortable
        ? '<span class="grip" title="拖动排序">' + icon('grip-vertical', 15) + '</span>'
        : '';
      const action = busy ? '更新中' : kind === 'upload' ? '上传更新' : '更新';
      return (
        '<tr data-provider-slug="' +
        slug +
        '">' +
        '<td class="name-cell">' +
        grip +
        '<b>' +
        name +
        '</b></td>' +
        '<td class="slug-cell" dir="ltr">' +
        slug +
        '</td>' +
        '<td class="node-cell">' +
        esc(p.nodeCount ?? '—') +
        '<span class="brief"> 节点</span></td>' +
        '<td class="time-cell"><time title="' +
        esc(updated ? new Date(updated).toLocaleString() : '尚未更新') +
        '">' +
        localDate(updated) +
        '</time></td>' +
        '<td class="action-cell"><div class="row-tools"><div class="copy-group">' +
        '<button data-sub="copy" title="复制 Clash / Shadowrocket（小火箭）完整配置链接" aria-label="复制 ' +
        name +
        ' 的 Clash / Shadowrocket（小火箭）完整配置链接">复制链接<span class="brief copy-for">Clash / 小火箭</span></button>' +
        '<button data-sub="links" title="完整配置、Clash 节点链接与下载" aria-label="' +
        name +
        ' 的其他链接与下载" aria-expanded="false" aria-controls="sub-menu">' +
        icon('chevron-down', 14) +
        '</button></div>' +
        '<button data-sub="update" ' +
        (busy ? 'disabled' : '') +
        '>' +
        action +
        '</button>' +
        '<button data-sub="more" title="编辑、历史版本与更多" aria-controls="sub-menu" aria-expanded="false" aria-label="' +
        name +
        ' 更多操作">' +
        icon('ellipsis', 20) +
        '</button>' +
        '</div></td><td class="feedback"></td></tr>'
      );
    })
    .join('');
  rows.innerHTML =
    '<table class="register" aria-label="我的订阅"><thead><tr><th>订阅名称</th><th>Slug</th><th>节点数</th><th>最近更新</th><th><div class="purpose"><span>Clash / 小火箭</span><span>操作</span></div></th></tr></thead><tbody>' +
    rowsHtml +
    '</tbody></table>';
  if (sortable) bindProviderSorting();
  renderActivityNotice();
  restoreFocus();
}
function clearSearch() {
  byId('sub-filter').value = '';
  filterSubscriptions();
}
async function refreshList(btn) {
  btn.disabled = true;
  try {
    await loadProviders({ silent: true });
  } finally {
    btn.disabled = false;
  }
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
  const idx = cachedProviders.findIndex((p) => p.slug === slug);
  const options = links
    ? [
        ['copy', 'copy', 'Clash / Shadowrocket（小火箭）', '复制完整配置链接 · 小火箭兼容性待验证'],
        ['provider', 'network', '复制 Clash 节点链接', '仅节点，供已有配置中的 Provider 使用'],
        ['download', 'download', '下载完整配置', '保存为 YAML 文件'],
      ]
    : [
        ['edit', 'pencil', '编辑订阅'],
        ['history', 'history', '历史版本'],
        ...(idx > 0 ? [['up', 'arrow-up', '上移一位']] : []),
        ...(idx < cachedProviders.length - 1 ? [['down', 'arrow-down', '下移一位']] : []),
        ...(pending.has(slug) ? [] : [['delete', 'trash-2', '移除订阅']]),
      ];
  subMenu.innerHTML = options
    .map(
      ([key, glyph, label, note]) =>
        (key === 'delete' ? '<hr>' : '') +
        '<button data-action="' +
        key +
        '" class="' +
        (key === 'delete' ? 'danger' : '') +
        '">' +
        icon(glyph, 16) +
        '<span>' +
        label +
        (note ? '<small>' + note + '</small>' : '') +
        '</span></button>'
    )
    .join('');
  subMenu.classList.toggle('client-options', links);
  subMenu.hidden = false;
  const r = btn.getBoundingClientRect(),
    h = subMenu.offsetHeight,
    w = subMenu.offsetWidth;
  triggerY = r.top;
  subMenu.style.left = Math.max(12, Math.min(innerWidth - w - 12, r.right - w)) + 'px';
  subMenu.style.top =
    Math.max(
      8,
      Math.min(innerHeight - h - 8, r.bottom + h + 8 > innerHeight - 8 ? r.top - h - 7 : r.bottom + 7)
    ) + 'px';
  subMenu.dataset.slug = slug;
  subMenu.querySelector('button').focus({ preventScroll: true });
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
  if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  const buttons = [...subMenu.querySelectorAll('button')];
  buttons[
    (buttons.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) %
      buttons.length
  ].focus();
});
byId('providers-list').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-sub]');
  if (!btn) return;
  const slug = btn.closest('tr').dataset.providerSlug;
  if (btn.dataset.sub === 'copy') return copyConfigLink(slug);
  if (btn.dataset.sub === 'update') return quickUpdate(slug);
  openMenu(btn, slug, btn.dataset.sub === 'links');
});
subMenu.addEventListener('click', (e) => {
  const key = e.target.closest('button')?.dataset.action;
  if (!key) return;
  const slug = subMenu.dataset.slug;
  closeMenu(true);
  if (key === 'copy') return copyConfigLink(slug);
  if (key === 'provider') return copyProviderLink(slug);
  if (key === 'download') return exportLink(slug, 'download');
  if (key === 'edit') return openEditModal(slug);
  if (key === 'history') {
    backToRow = { slug, y: scrollY };
    byId('history-slug').value = slug;
    byId('history-type').value = 'all';
    historyLoaded = false;
    goTab('history');
    return;
  }
  if (key === 'delete') return deleteProvider(slug);
  const next =
    cachedProviders[cachedProviders.findIndex((p) => p.slug === slug) + (key === 'up' ? -1 : 1)];
  if (next) reorderProviders(slug, next.slug);
});
async function exportLink(slug, kind) {
  const generation = sessionGeneration;
  try {
    const res = await api('/api/providers/' + encodeURIComponent(slug) + '/links');
    if (!loggedIn || generation !== sessionGeneration) return;
    const value = kind === 'provider' ? res.data?.providerUrl : res.data?.configUrl;
    if (!res.ok || !value) throw Error('获取链接失败');
    if (kind === 'download') {
      const response = await fetch(value, {
        redirect: 'error',
        cache: 'no-store',
        signal: sessionRequests.signal,
      });
      if (!response.ok) throw Error('下载失败');
      const file = await response.blob();
      if (!loggedIn || generation !== sessionGeneration) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = slug + '.yaml';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      showToast('已开始下载完整配置');
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      showToast(
        kind === 'provider'
          ? '已复制 Clash 节点链接（Provider）'
          : '已复制完整配置链接 · Clash / 小火箭'
      );
    } catch {
      if (!loggedIn || generation !== sessionGeneration) return;
      byId('manual-copy').querySelector('h3').textContent =
        kind === 'provider' ? 'Clash 节点链接（Provider）' : 'Clash / 小火箭完整配置链接';
      byId('copy-text').value = value;
      byId('manual-copy').classList.add('show');
    }
  } catch {
    if (loggedIn) showToast(kind === 'download' ? '下载失败，请稍后重试' : '获取链接失败，请稍后重试');
  }
}
function copyProviderLink(slug) {
  return exportLink(slug, 'provider');
}
function copyConfigLink(slug) {
  return exportLink(slug, 'copy');
}
async function runUpdate(prefix, slug, name, url, userAgent, fetchMode) {
  if (pending.has(slug)) return showToast('此订阅正在更新，请稍候');
  const isAdd = prefix === 'update',
    isQuick = prefix === 'quick';
  const revision = addRevision;
  const status = byId(prefix + '-status'),
    button = byId(prefix + '-save');
  const generation = sessionGeneration;
  if (!isQuick && fetchMode === 'upload' && !byId(prefix + '-file').files[0]?.size) {
    showStatus(status, false, '请选择非空的订阅文件');
    return;
  }
  if (
    isAdd &&
    cachedProviders.some((p) => p.slug === slug) &&
    !(await ask('标识已存在', '将更新同一条订阅并继续沿用已有固定链接。是否继续？', '继续更新'))
  )
    return;
  pending.add(slug);
  const id = startUpdate(slug, name, fetchMode);
  if (button) button.disabled = true;
  if (status) showStatus(status, true, '正在获取并校验订阅，请稍候…');
  filterSubscriptions();
  try {
    const res = await publishSubscription(prefix, slug, name, url, userAgent, fetchMode);
    if (!loggedIn || generation !== sessionGeneration) return;
    finishUpdate(id, res);
    if (!res.ok || !res.data) {
      if (status && (isAdd ? revision === addRevision : editingSlug === slug))
        showStatus(status, false, activityText(res.error?.message || '更新失败，请检查来源后重试'));
      return;
    }
    if (isAdd) {
      if (revision === addRevision) {
        closeAdd();
        clearSearch();
      }
    } else if (!isQuick && editingSlug === slug) closeEditModal();
    const d = res.data;
    invalidateSecondaryViews();
    upsertProviderLocal({
      slug,
      name,
      latestVersion: { versionId: d.versionId, sha256: d.sha256, updatedAt: d.updatedAt },
      nodeCount: d.nodeCount,
      sourceHost: d.sourceHost,
      ...(fetchMode === 'upload' || d.settingsSaved === false
        ? {}
        : { sourceUrl: url, userAgent, fetchMode }),
    });
    loadProviders({ silent: true });
    if (currentTab === 'history') loadHistory({ silent: true });
  } finally {
    if (button) button.disabled = false;
    if (loggedIn && generation === sessionGeneration) {
      pending.delete(slug);
      filterSubscriptions();
    }
  }
}
async function quickUpdate(slug) {
  const p = cachedProviders.find((p) => p.slug === slug);
  if (!p || !p.sourceUrl) return openEditModal(slug);
  if (
    !(await ask(
      '更新订阅',
      '从已保存的来源获取「' + (p.name || slug) + '」的新内容。更新失败时会保留原版本。',
      '开始更新'
    ))
  )
    return;
  return runUpdate(
    'quick',
    slug,
    p.name || slug,
    p.sourceUrl,
    p.userAgent || USER_AGENT_OPTIONS[0],
    p.fetchMode || 'auto'
  );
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
  return runUpdate(prefix, slug, name, url, getUserAgentValue(prefix), mode);
}
function swapTheme() {
  const root = document.documentElement;
  const dark = root.dataset.theme
    ? root.dataset.theme === 'dark'
    : matchMedia('(prefers-color-scheme:dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
}
let searching = false;
async function openFind() {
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
          '"><b>' +
          esc(x.name || x.slug) +
          '</b><small>' +
          esc(x.slug) +
          '</small>' +
          icon('arrow-right', 15) +
          '</button>'
      );
  }
  if (searching) html.push('<p class="sync-hint" role="status">正在查找…</p>');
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
  if (isSub && byId('sub-filter').value) clearSearch();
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

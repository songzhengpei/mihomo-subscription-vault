import { svg } from "./icons.ts";

export const activityHtml = `
    <div class="tab-content" id="tab-activity">
      <section class="card activity-card" aria-label="订阅更新记录">
        <div class="activity-tools">
          <div class="activity-controls">
            <select id="activity-filter" aria-label="按更新结果筛选" onchange="renderActivity()">
              <option value="all">全部状态</option>
              <option value="running">更新中</option>
              <option value="success">已完成</option>
              <option value="partial">部分成功</option>
              <option value="failure">更新失败</option>
            </select>
            <span id="activity-total"></span>
          </div>
          <div class="row-tools row-pair">
            <button type="button" class="row-main history-link" onclick="openActivityHistory()">${svg("history", 16)}历史版本</button>
            <button class="row-danger" type="button" id="activity-clear" onclick="clearActivity()" disabled>${svg("trash-2", 15)}清空记录</button>
          </div>
        </div>
        <div id="activity-list"></div>
      </section>
    </div>
    <div class="sr" id="activity-live" role="status" aria-live="polite" aria-atomic="true"></div>`;

// Keep only display fields, never the request, source URL, key or response object.
// The monotonic id also prevents a late response reviving a signed-out session.
export const activityScript = String.raw`
    let updateSequence = 0;
    let updateEntries = [];
    let updateTimer = null;
    let completionSequence = 0;
    // Server history never drives inline feedback, notifications or running timers.
    let savedActivity = new Map();
    let activityRequest = 0;
    let activityLoading = false;
    let activityClearing = false;
    let activityFailed = false;
    const activityLabels = {
      success: { title: '已完成', inline: '更新完成', icon: 'circle-check' },
      partial: { title: '部分成功', inline: '部分成功', icon: 'circle-alert' },
      failure: { title: '更新失败', inline: '更新失败', icon: 'circle-x' },
      running: { title: '更新中', inline: '正在更新', icon: 'loader-circle' },
    };

    function activityText(value) {
      return String(value || '')
        .replace(/(?:[a-z][\w+.-]{0,30}:)?\/\/[^\s"'<>，。；、]+/gi, '[链接已隐藏]')
        .replace(/\b(?:(?:access[_-]?|refresh[_-]?)?token|api[_-]?key|password|secret|bearer)["']?\s*(?:=|:|\s)\s*["']?[^\s"'<>，。；、]+/gi, '[凭据已隐藏]')
        .replace(/[A-Za-z0-9_-]{32,}/g, '[已隐藏]');
    }

    function activityMethod(method) {
      switch (method) {
        case 'auto': return '自动获取';
        case 'upload': return '文件上传';
        case 'direct': return '直连';
        case 'browser': return '浏览器';
        case 'relay': return '私有中继';
        default: return '';
      }
    }

    function activitySync(status) {
      switch (status) {
        case 'updated': return '主配置已同步';
        case 'unchanged': return '主配置无需变更';
        case 'failed': return '主配置未同步';
        default: return '';
      }
    }

    function activityChange(isNew) {
      return isNew === false ? '内容未变化' : isNew === true ? '已发布新版本' : '';
    }

    function activityVersion(value) {
      if (typeof value !== 'string') return '';
      // Generated snapshot ids are longer than the generic credential cutoff.
      return /^\d{8}T\d{6}Z-[a-f\d]{8}-[a-f\d]{16}$/i.test(value) ? value : activityText(value);
    }

    function activityDateValid(ms) {
      return Number.isFinite(ms) && Math.abs(ms) <= 8640000000000000;
    }

    function readSavedActivity(records) {
      const next = new Map();
      for (const row of records) {
        if (!row || typeof row.id !== 'string' || !row.id || next.has(row.id) ||
            typeof row.slug !== 'string' || !activityDateValid(row.started) ||
            !['success', 'partial', 'failure'].includes(row.state)) continue;
        const reason = [];
        if (row.settingsFailed === true && !String(row.reason || '').includes('来源设置未保存')) reason.push('来源设置未保存。');
        if (typeof row.reason === 'string') reason.push(activityText(row.reason));
        next.set(row.id, {
          // Keep the DOM id stable across refreshes without injecting a server id.
          id: savedActivity.get(row.id)?.id ?? ++updateSequence,
          slug: row.slug, state: row.state, started: row.started,
          trace: row.trace, activityId: row.id, legacy: row.legacy === true,
          done: activityDateValid(row.done) ? row.done : null,
          elapsed: Number.isFinite(row.elapsed) && row.elapsed >= 0 ? row.elapsed : null,
          nodes: Number.isInteger(row.nodes) && row.nodes >= 0 ? row.nodes : null,
          method: activityMethod(row.method), sync: activitySync(row.sync),
          version: activityVersion(row.version),
          change: activityChange(row.isNew), reason: reason.join(' '),
        });
      }
      return next;
    }

    async function loadActivity() {
      if (!loggedIn || activityClearing) return;
      const request = ++activityRequest;
      activityLoading = true;
      activityFailed = false;
      renderActivity();
      const res = await api('/api/activity').catch(() => null);
      if (!loggedIn || request !== activityRequest) return;
      activityLoading = false;
      activityFailed = !res?.ok || !Array.isArray(res.data);
      if (!activityFailed) savedActivity = readSavedActivity(res.data);
      else if ((savedActivity.size || updateEntries.length) && byId('tab-activity').classList.contains('active')) {
        showToast('更新记录加载失败，请稍后重试');
      }
      renderActivity();
    }

    function mergedActivity() {
      const entries = [];
      const ids = new Set();
      for (const item of updateEntries) {
        if (item.activityId && ids.has(item.activityId)) continue;
        if (item.activityId) ids.add(item.activityId);
        entries.push(item);
      }
      for (const [activityId, item] of savedActivity) {
        if (!ids.has(activityId)) entries.push(item);
      }
      // Limit by completion, then display chronologically by start time.
      entries.sort((a, b) => (b.done ?? b.started) - (a.done ?? a.started));
      let completed = 0;
      return entries.filter(row => row.state === 'running' || ++completed <= 100)
        .sort((a, b) => b.started - a.started);
    }

    function updateActivityViews() {
      // The subscriptions tab needs the live result and badge, not a hidden log.
      if (byId('tab-activity').classList.contains('active')) renderActivity();
      else renderActivityNotice();
    }

    function startUpdate(slug, name, fetchMode) {
      const item = {
        id: ++updateSequence, slug: String(slug || ''), name: activityText(name || slug),
        started: Date.now(), state: 'running', method: activityMethod(fetchMode),
        reason: '', version: '', sync: '', seen: false, closed: false, expanded: false
      };
      updateEntries.unshift(item);
      byId('activity-live').textContent = item.name + ' 正在更新';
      updateActivityViews();
      if (updateTimer === null) updateTimer = setInterval(tickActivity, 1000);
      return item.id;
    }

    function finishUpdate(id, res) {
      const item = updateEntries.find(row => row.id === id);
      if (!item || item.state !== 'running') return;
      const data = res?.data;
      const published = res?.ok === true && !!data;
      item.activityId = typeof res?.activityId === 'string' ? res.activityId : '';
      item.trace = res?.trace;
      item.unsaved = res?.activitySaved === false;
      item.done = Date.now();
      item.elapsed = published && Number.isFinite(data.elapsedMs) && data.elapsedMs >= 0
        ? data.elapsedMs : Math.max(0, item.done - item.started);
      item.seen = false;
      if (published) {
        const sync = data.mainConfigSync;
        const partial = sync?.status === 'failed' || data.settingsSaved === false || item.trace?.stagingSaved === false;
        item.state = partial ? 'partial' : 'success';
        item.method = activityMethod(data.fetchMethod) || item.method;
        item.nodes = Number.isInteger(data.nodeCount) && data.nodeCount >= 0 ? data.nodeCount : null;
        item.version = activityVersion(data.versionId);
        item.change = activityChange(data.isNew) || '已保存';
        const notes = [];
        item.settingsFailed = data.settingsSaved === false;
        if (item.trace?.stagingSaved === false) notes.push('发布记录未保存。');
        if (item.settingsFailed) notes.push('订阅已发布，但来源设置未保存。请在编辑中重新保存。');
        item.sync = activitySync(sync?.status);
        if (sync?.status === 'failed') {
          notes.push('订阅已保存，主配置未同步。' + activityText(sync.message || '请稍后重试。'));
        }
        item.reason = notes.join('\n');
      } else {
        item.state = 'failure';
        item.reason = activityText(res?.error?.message || '没有收到有效结果，请先查看历史版本，再决定是否重试。');
      }
      // Keep the latest completions even when a slow request finishes out of order.
      item.completed = ++completionSequence;
      updateEntries = updateEntries.filter(row => row.state === 'running' || row.completed > completionSequence - 100);
      if (!updateEntries.some(row => row.state === 'running')) {
        clearInterval(updateTimer);
        updateTimer = null;
      }
      byId('activity-live').textContent = [item.name, activityLabels[item.state].title, item.reason].filter(Boolean).join(' ');
      updateActivityViews();
    }

    function activityDuration(ms) {
      if (ms < 1000) return Math.round(ms) + ' 毫秒';
      if (ms < 60000) return Number((ms / 1000).toFixed(2)) + ' 秒';
      return Math.floor(ms / 60000) + ' 分 ' + Math.floor(ms / 1000 % 60) + ' 秒';
    }

    function tickActivity() {
      document.querySelectorAll('[data-activity-start]').forEach(el => {
        el.textContent = Math.max(0, Math.floor((Date.now() - Number(el.dataset.activityStart)) / 1000)) + ' 秒';
      });
    }

    function activityProgress(item) {
      return '<span aria-hidden="true">已等待 <span data-activity-start="' + item.started + '">0 秒</span></span>';
    }

    function activitySummary(item) {
      const fields = [];
      if (item.state === 'running') {
        fields.push(activityProgress(item));
      } else {
        if (item.change) fields.push(item.change);
        if (item.nodes != null) fields.push(item.nodes + ' 个节点');
        if (item.elapsed != null) fields.push(activityDuration(item.elapsed));
      }
      if (item.method) fields.push(item.method);
      if (item.sync) fields.push(item.sync);
      if (item.state === 'failure' && item.reason) fields.unshift(esc(item.reason));
      return fields.join(' · ');
    }

    function activityGlyph(item) {
      return '<span class="activity-glyph" aria-hidden="true">' + icon(activityLabels[item.state].icon, 19) + '</span>';
    }

    const activityTime = new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).format;

    const phaseNames = {
      metadata:'读取版本', fetch:'获取内容', validation:'内容校验', dependencies:'关联订阅',
      render:'生成配置', publish:'发布版本', settings:'保存设置', sync:'主配置同步'
    };
    const sourceFormats = {'full-config':'完整配置',provider:'节点 YAML','uri-list':'URI 列表',sip008:'SIP008'};
    const countValid = n => Number.isSafeInteger(n) && n >= 0;
    function activityDetails(item) {
      const trace = item.trace || {};
      const steps = Object.entries(phaseNames)
        .filter(([key]) => countValid(trace.timings?.[key]) && (key !== 'sync' || item.sync))
        .map(([key, label]) => label + ' ' + activityDuration(trace.timings[key]));
      const requests = Array.isArray(trace.attempts) ? trace.attempts.slice(0,3).map(attempt => {
        if (!attempt || !activityMethod(attempt.method)) return '';
        const status = countValid(attempt.status) ? 'HTTP ' + attempt.status : activityText(attempt.error);
        return [activityMethod(attempt.method), status, countValid(attempt.ms) && activityDuration(attempt.ms)].filter(Boolean).join(' · ');
      }).filter(Boolean) : [];
      const parsed = [
        Object.hasOwn(sourceFormats,trace.format) && sourceFormats[trace.format],
        countValid(trace.bytes) && trace.bytes.toLocaleString('zh-CN') + ' 字节',
        countValid(trace.inline) && '内联 ' + trace.inline + ' 个节点',
      ].filter(Boolean);
      const dependencies = countValid(trace.providers) && trace.providers > 0 ?
        [trace.providers + ' 个分订阅', countValid(trace.dependencyNodes) && '共 ' + trace.dependencyNodes + ' 个节点',
          countValid(trace.excluded) && '过滤 ' + trace.excluded + ' 个'].filter(Boolean).join(' · ') : '';
      const failure = Object.hasOwn(phaseNames,trace.failedAt) && phaseNames[trace.failedAt];
      const rows = [
        ['失败环节', failure],
        ['失败原因', item.state === 'failure' && item.reason],
        ['异常详情', item.state === 'partial' && item.reason],
        ['订阅标识', activityText(item.slug)],
        [item.legacy ? '抓取时间' : '开始时间', activityTime(item.started)],
        ['完成时间', item.done != null && activityTime(item.done)],
        ['总耗时', countValid(item.elapsed) && activityDuration(item.elapsed)],
        ['获取方式', activityMethod(trace.mode) || item.method],
        ['请求过程', requests.join('\n')],
        ['订阅内容', parsed.join(' · ')],
        ['关联订阅', dependencies],
        ['更新结果', [item.change || (item.legacy && item.state === 'success' && '发布完成'), countValid(item.nodes) && item.nodes + ' 个节点'].filter(Boolean).join(' · ')],
        ['来源设置', trace.settingsSaved === true ? '已保存' : trace.settingsSaved === false ? '保存失败' : ''],
        ['主配置', item.sync || (trace.timings?.sync != null && ['main','imm'].includes(item.slug) && '本次未触发联动')],
        ['分段耗时', steps.join(' · ')],
        ['版本号', item.version],
        ['请求编号', /^[a-f0-9]{16}$/.test(item.activityId || '') && item.activityId],
        ['记录保存', item.unsaved ? '服务端保存失败，本条记录仅在当前页面可见' : trace.stagingSaved === false ? '未写入原始处理记录' : ''],
        ['历史信息', item.legacy && '旧记录缺少耗时和主配置同步结果。'],
      ];
      return '<dl>' + rows.filter(pair => pair[1]).map(pair => '<dt>' + pair[0] + '</dt><dd>' + esc(pair[1]) + '</dd>').join('') + '</dl>';
    }

    // Keep the native details keyboard behaviour. Only the first expansion
    // of a row needs the formatted trace, and it never requires another fetch.
    const visibleActivity = new Map();
    byId('activity-list').addEventListener('toggle', ({ target }) => {
      const item = visibleActivity.get(target.id);
      if (!target.open || !item) return;
      const body = target.querySelector('.activity-detail');
      if (!body.firstChild) body.innerHTML = activityDetails(item);
    }, true);

    function activityRow(item) {
      visibleActivity.set('activity-item-' + item.id, item);
      const name = item.name || activityText(cachedProviders.find(p => p.slug === item.slug)?.name || item.slug);
      const summary = activitySummary(item);
      return '<details class="activity-item activity-' + item.state + '" id="activity-item-' + item.id + '">' +
        '<summary class="activity-head">' + activityGlyph(item) +
        '<span class="activity-copy"><span class="activity-title">' + esc(name) + '</span>' +
        (summary ? '<span class="activity-meta">' + summary + '</span>' : '') + '</span>' +
        '<span class="activity-time">' + activityTime(item.started) + '</span>' +
        '<span class="activity-result">' + activityLabels[item.state].title + '</span>' +
        '<span class="activity-chevron" aria-hidden="true">' + icon('chevron-down', 16) + '</span></summary>' +
        '<div class="activity-detail"></div></details>';
    }

    function activityBrief(item) {
      if (item.state === 'running') return activityProgress(item);
      if (item.state === 'failure') return esc(item.reason);
      if (item.state === 'partial') {
        return ['订阅已保存', item.settingsFailed && '来源设置未保存', item.trace?.stagingSaved === false && '发布记录未保存', item.sync].filter(Boolean).join('，');
      }
      return [
        item.change === '内容未变化' && item.change,
        item.nodes != null && item.nodes + ' 个节点',
        activityDuration(item.elapsed),
        item.sync,
      ].filter(Boolean).join(' · ');
    }

    function activityFeedback(item) {
      const label = activityLabels[item.state];
      const detailId = 'activity-detail-' + item.id;
      const dismiss = item.state === 'running' ? '' :
        '<button type="button" class="dismiss" title="收起更新结果，仍可在记录中查看" aria-label="收起更新结果" onclick="hideResult(' + item.id + ')">' + icon('x', 15) + '</button>';
      return '<div class="feedback-line state-' + item.state + '"><div class="line-summary">' +
        icon(label.icon, 16) + '<b>' + label.inline + '</b><span>' + activityBrief(item) + '</span></div>' +
        '<button type="button" class="show-log" aria-expanded="' + item.expanded + '" aria-controls="' + detailId +
        '" onclick="toggleDetail(' + item.id + ')">' + (item.expanded ? '收起详情' : '查看详情') + ' ' + icon('chevron-down', 13) +
        '</button>' + dismiss + '</div><div class="result-body" id="' + detailId + '"' +
        (item.expanded ? '>' + activityDetails(item) : ' hidden>') + '</div>';
    }

    const noticeKeys = new WeakMap();
    function renderActivityNotice() {
      const restoreFocus = rememberRow();
      const badge = updateEntries.filter(row => row.state === 'running' || !row.seen).length;
      document.querySelectorAll('[data-activity-count]').forEach(el => {
        el.hidden = !badge;
        el.textContent = badge ? String(badge) : '';
      });
      const latest = new Map();
      for (const item of updateEntries) {
        // Dismissing an update must not reveal an older one for this slug.
        if (!latest.has(item.slug)) latest.set(item.slug, item);
      }
      for (const row of document.querySelectorAll('tr[data-provider-slug]')) {
        const result = row.querySelector('.feedback');
        if (!result) continue;
        const item = latest.get(row.dataset.providerSlug);
        if (!item || item.closed) {
          if (noticeKeys.delete(result)) result.replaceChildren();
          continue;
        }
        const key = item.id + ':' + item.state + ':' + item.expanded;
        if (noticeKeys.get(result) === key) continue;
        result.innerHTML = activityFeedback(item);
        noticeKeys.set(result, key);
      }
      tickActivity();
      restoreFocus();
    }

    function toggleDetail(id) {
      const item = updateEntries.find(row => row.id === id);
      if (!item) return;
      item.expanded = !item.expanded;
      item.seen = true;
      renderActivityNotice();
    }

    function hideResult(id) {
      const item = updateEntries.find(row => row.id === id);
      if (!item || item.state === 'running') return;
      item.closed = item.seen = true;
      renderActivityNotice();
    }

    function openActivityHistory() {
      byId('history-slug').value = '';
      byId('history-type').value = 'all';
      historyLoaded = false;
      goTab('history');
    }

    function emptyActivity(hasEntries) {
      if (!hasEntries && activityLoading) return '<div class="activity-empty" role="status">正在加载记录…</div>';
      if (!hasEntries && activityFailed) {
        return '<div class="activity-empty"><strong role="alert">更新记录加载失败</strong>' +
          '<button type="button" class="btn btn-outline" onclick="loadActivity()">重试</button></div>';
      }
      return '<div class="activity-empty">' + icon('history', 32) + '<strong>' +
        (hasEntries ? '暂无符合条件的记录' : '还没有更新记录') +
        '</strong><p class="activity-subtitle">' + (hasEntries ? '换个状态查看其他更新。' : '添加或更新订阅后，在这里查看进度和结果。') + '</p></div>';
    }

    function renderActivity() {
      const filter = byId('activity-filter').value;
      const entries = mergedActivity();
      const visible = entries.filter(row => filter === 'all' || row.state === filter);
      if (byId('tab-activity').classList.contains('active')) {
        visible.forEach(row => { row.seen = true; });
      }
      const list = byId('activity-list');
      const expanded = Array.from(list.querySelectorAll('details[open]'), el => el.id);
      const focused = list.contains(document.activeElement) ? document.activeElement.closest('details')?.id : '';
      const clear = byId('activity-clear');
      clear.disabled = activityClearing || !entries.some(row => row.state !== 'running');
      byId('activity-total').textContent = visible.length + ' 条';
      visibleActivity.clear();
      list.innerHTML = visible.length ? visible.map(activityRow).join('') : emptyActivity(entries.length > 0);
      for (const id of expanded) {
        const item = byId(id);
        if (item) item.open = true;
      }
      if (focused) byId(focused)?.querySelector('summary')?.focus({preventScroll:true});
      renderActivityNotice();
    }

    async function clearActivity() {
      const session = sessionGeneration;
      if (!loggedIn || activityClearing || !await ask('清空更新记录','仅删除更新记录，保留历史版本。','清空记录',true)) return;
      if (!loggedIn || session !== sessionGeneration || activityClearing) return;
      const request = ++activityRequest;
      const cutoff = completionSequence;
      activityClearing = true;
      activityLoading = false;
      renderActivity();
      const res = await api('/api/activity', { method: 'DELETE' }).catch(() => null);
      if (!loggedIn || request !== activityRequest) return;
      activityClearing = false;
      if (!res?.ok) {
        showToast('清空记录失败，请稍后重试');
        renderActivity();
        return;
      }
      savedActivity = readSavedActivity(Array.isArray(res.data) ? res.data : []);
      activityFailed = false;
      updateEntries = updateEntries.filter(row => row.state === 'running' || row.completed > cutoff);
      if (completionSequence === cutoff) byId('activity-live').textContent = '';
      byId('activity-filter').value = 'all';
      renderActivity();
    }

    function resetActivity() {
      ++activityRequest;
      activityLoading = activityClearing = activityFailed = false;
      savedActivity.clear();
      clearInterval(updateTimer);
      updateTimer = null;
      updateEntries = [];
      byId('activity-live').textContent = '';
      byId('activity-filter').value = 'all';
      renderActivity();
    }
`;

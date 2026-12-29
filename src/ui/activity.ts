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
    let activityRenderedKey = '';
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

    // Only show a short explanation. The server retains the diagnostic trace.
    function updateFailure(reason) {
      const text = String(reason || '');
      if (/HTTP\s*(401|403)\b|拒绝访问/i.test(text)) return '访问被拒绝，请检查订阅链接';
      if (/HTTP\s*(404|410)\b/i.test(text)) return '未找到订阅，请检查链接';
      if (/HTTP\s*429\b/i.test(text)) return '请求过于频繁，请稍后重试';
      if (/超时|timeout/i.test(text)) return '连接超时，请稍后重试';
      if (/HTTP\s*5\d\d\b/i.test(text)) return '订阅服务暂时不可用';
      if (text==='来源设置正在更新，请稍后重试' || text==='来源更新已中断，请显式选择仅私有中继并在线更新') return text;
      if (text === '订阅列表已变化，请刷新后重试' || text === '来源设置已变更，请刷新后重试') return text;
      if (/请选择非空的订阅文件/.test(text)) return '请选择非空的订阅文件';
      if (/未收到响应|请求未完成/.test(text)) return '请先查看历史版本，再决定是否重试';
      if (/超过大小限制/.test(text)) return '订阅文件过大';
      if (/没有发现有效节点|未找到 proxies|内容为空/.test(text)) return '未找到可用节点';
      if (/分订阅|关联订阅/.test(text)) return '请先更新关联订阅';
      if (/HTML|YAML|配置格式|必要字段|节点格式|解析|proxies/i.test(text)) return '无法识别订阅内容，请检查格式';
      if (/中继/.test(text)) return '中继连接失败，请检查获取方式';
      if (/浏览器抓取/.test(text)) return '获取失败，请尝试其他获取方式';
      if (/上游|网络|直连|离线|HTTP|响应体/.test(text)) return '无法获取订阅，请检查链接或网络';
      if (/发布|写入|保存/.test(text)) return '未能保存订阅，请稍后重试';
      if (/^主配置|^无法连接家里路由器|^路由器节点优选/.test(text)) return text;
      if (!text || /旧记录/.test(text)) return '';
      return '请检查订阅来源后重试';
    }

    function partialUpdate(settingsFailed, sync, stagingFailed, shadowrocketFailed, aggregateFailed) {
      const notes = [];
      if (settingsFailed) notes.push('来源设置未保存');
      if (sync === 'failed') notes.push('主配置未同步');
      if (aggregateFailed) notes.push('main 聚合更新失败');
      if (shadowrocketFailed) notes.push('小火箭订阅生成失败');
      if (stagingFailed) notes.push('发布记录未保存');
      return '订阅已保存，' + (notes.join('，') || '部分操作未完成');
    }

    function activityDateValid(ms) {
      return Number.isFinite(ms) && Math.abs(ms) <= 8640000000000000;
    }

    // Show the actual channel after automatic fallback, never arbitrary trace text.
    function activityChannel(method, trace) {
      const channels = { direct: '直连', browser: '浏览器', relay: '中继', upload: '上传', edge: '路由器' };
      for (const key of [method, trace?.attempts?.at?.(-1)?.method, trace?.mode]) {
        if (typeof key === 'string' && Object.hasOwn(channels, key)) return channels[key];
      }
      return method === 'auto' || trace?.mode === 'auto' ? '自动' : '';
    }

    function readSavedActivity(records) {
      const next = new Map();
      for (const row of records) {
        if (!row || typeof row.id !== 'string' || !row.id || next.has(row.id) ||
            typeof row.slug !== 'string' || !activityDateValid(row.started) ||
            !['success', 'partial', 'failure'].includes(row.state)) continue;
        // Earlier entries recorded this failure only in the server's fixed note.
        const shadowrocketFailed = row.shadowrocketSync?.status === 'failed' ||
          (row.state === 'partial' && String(row.reason).includes('小火箭订阅生成失败'));
        const state = row.state === 'success' && shadowrocketFailed ? 'partial' : row.state;
        const reason = state === 'failure' ? updateFailure(row.reason) :
          state === 'partial' ? partialUpdate(row.settingsFailed, row.sync, row.trace?.stagingSaved === false, shadowrocketFailed, row.aggregateFailed) : '';
        next.set(row.id, {
          slug: row.slug, state, started: row.started,
          channel: activityChannel(row.method, row.trace),
          done: activityDateValid(row.done) ? row.done : null,
          elapsed: Number.isFinite(row.elapsed) && row.elapsed >= 0 ? row.elapsed : null,
          nodes: Number.isInteger(row.nodes) && row.nodes >= 0 ? row.nodes : null,
          unchanged: row.isNew === false, reason,
        });
      }
      return next;
    }

    async function loadActivity() {
      if (!loggedIn || activityClearing) return;
      const request = ++activityRequest;
      const hasExisting = savedActivity.size > 0 || updateEntries.length > 0;
      activityLoading = !hasExisting;
      activityFailed = false;
      if (activityLoading) renderActivity();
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

    function startUpdate(slug, name, method) {
      const item = {
        id: ++updateSequence, slug: String(slug || ''), name: activityText(name || slug),
        channel: activityChannel(method),
        started: Date.now(), state: 'running', reason: '', seen: false, closed: false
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
      item.channel = activityChannel(data?.fetchMethod, res?.trace) || item.channel;
      item.activityId = typeof res?.activityId === 'string' ? res.activityId : '';
      item.unsaved = res?.activitySaved === false;
      item.done = Date.now();
      item.elapsed = published && Number.isFinite(data.elapsedMs) && data.elapsedMs >= 0
        ? data.elapsedMs : Math.max(0, item.done - item.started);
      item.seen = false;
      if (published) {
        const sync = data.mainConfigSync?.status;
        const stagingFailed = res.trace?.stagingSaved === false;
        const shadowrocketFailed = data.shadowrocketSync?.status === 'failed';
        const partial = sync === 'failed' || data.settingsSaved === false || stagingFailed || shadowrocketFailed || data.aggregateFailed;
        item.state = partial ? 'partial' : 'success';
        item.nodes = Number.isInteger(data.nodeCount) && data.nodeCount >= 0 ? data.nodeCount : null;
        item.unchanged = data.isNew === false;
        if (partial) item.reason = partialUpdate(data.settingsSaved === false, sync, stagingFailed, shadowrocketFailed, data.aggregateFailed);
      } else {
        item.state = 'failure';
        item.reason = updateFailure(res?.error?.message) || '请检查历史版本后重试';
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
      return item.state;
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
      if (item.state === 'running') return activityProgress(item);
      const fields = [];
      if (item.reason) fields.push(item.reason);
      else if (item.state === 'success') {
        if (item.unchanged) fields.push('内容未变化');
        if (item.nodes != null) fields.push(item.nodes + ' 个节点');
        if (item.elapsed != null) fields.push(activityDuration(item.elapsed));
      }
      if (item.unsaved) fields.push('记录未保存');
      return esc(fields.join(' · '));
    }

    const activityTime = new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format;

    function activityRow(item) {
      const name = item.name || activityText(cachedProviders.find(p => p.slug === item.slug)?.name || item.slug);
      const summary = activitySummary(item);
      const label = activityLabels[item.state];
      return '<li class="activity-item activity-' + item.state + '">' +
        '<span class="activity-glyph" aria-hidden="true">' + icon(label.icon, 19) + '</span>' +
        '<span class="activity-copy"><span class="activity-title">' + esc(name) +
        (item.channel ? '<small class="activity-channel">' + item.channel + '</small>' : '') + '</span>' +
        (summary ? '<span class="activity-meta">' + summary + '</span>' : '') + '</span>' +
        '<span class="activity-time">' + activityTime(item.started) + '</span>' +
        '<span class="activity-result">' + label.title + '</span></li>';
    }

    function activityFeedback(item) {
      const label = activityLabels[item.state];
      const summary = activitySummary(item);
      const dismiss = item.state === 'running' ? '' :
        '<button type="button" class="dismiss" title="收起" aria-label="收起更新结果" onclick="hideResult(' + item.id + ')">' + icon('x', 15) + '</button>';
      return '<div class="feedback-line state-' + item.state + '"><div class="line-summary">' +
        icon(label.icon, 16) + '<b>' + label.inline + '</b>' + (summary ? '<span>' + summary + '</span>' : '') +
        '</div>' + dismiss + '</div>';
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
        const key = item.id + ':' + item.state;
        if (noticeKeys.get(result) === key) continue;
        result.innerHTML = activityFeedback(item);
        noticeKeys.set(result, key);
      }
      tickActivity();
      restoreFocus();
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
        '</strong></div>';
    }

    function renderActivity() {
      const filter = byId('activity-filter').value;
      const entries = mergedActivity();
      const visible = entries.filter(row => filter === 'all' || row.state === filter);
      if (byId('tab-activity').classList.contains('active')) {
        visible.forEach(row => { row.seen = true; });
      }
      const list = byId('activity-list');
      const clear = byId('activity-clear');
      clear.disabled = activityClearing || !entries.some(row => row.state !== 'running');
      const key =
        filter +
        '|' +
        (activityLoading ? 1 : 0) +
        '|' +
        (activityFailed ? 1 : 0) +
        '|' +
        entries.length +
        '|' +
        cachedProviders.map((p) => p.slug + '=' + (p.name || '')).join(';') +
        '|' +
        visible
          .map(
            (r) =>
              (r.id || r.slug) +
              ':' +
              r.state +
              ':' +
              (r.channel || '') +
              ':' +
              r.started +
              ':' +
              (r.done ?? '') +
              ':' +
              (r.nodes ?? '') +
              ':' +
              (r.unchanged ? 1 : 0) +
              ':' +
              (r.unsaved ? 1 : 0) +
              ':' +
              (r.reason || '')
          )
          .join(',');
      if (key !== activityRenderedKey) {
        activityRenderedKey = key;
        list.innerHTML = visible.length ? '<ul>' + visible.map(activityRow).join('') + '</ul>' : emptyActivity(entries.length > 0);
      }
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
      activityRenderedKey = '';
      savedActivity.clear();
      clearInterval(updateTimer);
      updateTimer = null;
      updateEntries = [];
      byId('activity-live').textContent = '';
      byId('activity-filter').value = 'all';
      renderActivity();
    }
`;

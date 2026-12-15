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
          <button class="btn btn-outline btn-sm" type="button" id="activity-clear" onclick="clearActivity()" disabled>清空记录</button>
        </div>
        <div id="activity-list"></div>
        <p class="activity-foot">仅保留本页最近 100 条更新记录，刷新或退出后清空。已保存的版本可在<button type="button" class="history-link" onclick="openActivityHistory()">历史版本</button>中查看。</p>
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
    const activityLabels = {
      success: { title: '已完成', inline: '更新完成', icon: 'circle-check' },
      partial: { title: '部分成功', inline: '部分成功', icon: 'circle-alert' },
      failure: { title: '更新失败', inline: '更新失败', icon: 'circle-x' },
      running: { title: '更新中', inline: '正在更新', icon: 'loader-circle' },
    };

    function activityText(value) {
      return String(value || '')
        .replace(/(?:https?|ss|ssr|vmess|vless|trojan|tuic|hysteria2?):\/\/[^\s"'<>，。；、]+/gi, '[链接已隐藏]')
        .replace(/\b(?:token|api[_-]?key|password|secret|bearer)\s*(?:=|:|\s)\s*[^\s"'<>，。；、]+/gi, '[凭据已隐藏]')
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

    function startUpdate(slug, name, fetchMode) {
      const item = {
        id: ++updateSequence, slug: String(slug || ''), name: activityText(name || slug),
        started: Date.now(), state: 'running', method: activityMethod(fetchMode),
        reason: '', version: '', sync: '', seen: false, closed: false, expanded: false
      };
      updateEntries.unshift(item);
      byId('activity-live').textContent = item.name + ' 正在更新';
      renderActivity();
      if (updateTimer === null) updateTimer = setInterval(tickActivity, 1000);
      return item.id;
    }

    function finishUpdate(id, res) {
      const item = updateEntries.find(row => row.id === id);
      if (!item || item.state !== 'running') return;
      const data = res?.data;
      const published = res?.ok === true && !!data;
      item.done = Date.now();
      item.elapsed = published && Number.isFinite(data.elapsedMs) && data.elapsedMs >= 0
        ? data.elapsedMs : Math.max(0, item.done - item.started);
      item.seen = false;
      if (published) {
        const sync = data.mainConfigSync;
        const partial = sync?.status === 'failed' || data.settingsSaved === false;
        item.state = partial ? 'partial' : 'success';
        item.method = activityMethod(data.fetchMethod) || item.method;
        item.nodes = Number.isInteger(data.nodeCount) && data.nodeCount >= 0 ? data.nodeCount : null;
        item.version = typeof data.versionId === 'string' ? data.versionId : '';
        item.change = data.isNew === false ? '内容未变化' : data.isNew === true ? '已发布新版本' : '已保存';
        const notes = [];
        item.settingsFailed = data.settingsSaved === false;
        if (item.settingsFailed) notes.push('订阅已发布，但来源设置未保存。请在编辑中重新保存。');
        if (sync?.status === 'updated') item.sync = '主配置已同步';
        if (sync?.status === 'unchanged') item.sync = '主配置无需变更';
        if (sync?.status === 'failed') {
          item.sync = '主配置未同步';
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
      renderActivity();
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
        fields.push(activityDuration(item.elapsed));
      }
      if (item.method) fields.push(item.method);
      if (item.sync) fields.push(item.sync);
      if (item.state === 'failure') fields.unshift(esc(item.reason));
      return fields.join(' · ');
    }

    function activityGlyph(item) {
      return '<span class="activity-glyph" aria-hidden="true">' + icon(activityLabels[item.state].icon, 19) + '</span>';
    }

    const activityTime = new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).format;

    function activityDetails(item) {
      const info = [
        ['订阅标识', item.slug],
        ['开始时间', activityTime(item.started)],
        ['完成时间', item.done != null && activityTime(item.done)],
        ['获取方式', item.method],
        ['更新结果', item.change],
        ['主配置', item.sync],
        ['版本号', item.version],
      ].filter(pair => pair[1]).map(pair => '<dt>' + pair[0] + '</dt><dd>' + esc(pair[1]) + '</dd>').join('');
      const note = item.state === 'partial' ? '<p class="activity-description">' + esc(item.reason) + '</p>' : '';
      return note + '<dl>' + info + '</dl>';
    }

    function activityRow(item) {
      return '<details class="activity-item activity-' + item.state + '" id="activity-item-' + item.id + '">' +
        '<summary class="activity-head">' + activityGlyph(item) +
        '<span class="activity-copy"><span class="activity-title">' + esc(item.name) + '</span>' +
        '<span class="activity-meta">' + activitySummary(item) + '</span></span>' +
        '<span class="activity-time">' + activityTime(item.started) + '</span>' +
        '<span class="activity-result">' + activityLabels[item.state].title + '</span>' +
        '<span class="activity-chevron" aria-hidden="true">' + icon('chevron-down', 16) + '</span></summary>' +
        '<div class="activity-detail">' + activityDetails(item) + '</div></details>';
    }

    function activityBrief(item) {
      if (item.state === 'running') return activityProgress(item);
      if (item.state === 'failure') return esc(item.reason);
      if (item.state === 'partial') {
        return ['订阅已保存', item.settingsFailed && '来源设置未保存', item.sync].filter(Boolean).join('，');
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
        (item.expanded ? '' : ' hidden') + '>' + activityDetails(item) + '</div>';
    }

    function renderActivityNotice() {
      const restoreFocus = rememberRow();
      const badge = updateEntries.filter(row => row.state === 'running' || !row.seen).length;
      document.querySelectorAll('[data-activity-count]').forEach(el => {
        el.hidden = !badge;
        el.textContent = badge ? String(badge) : '';
      });
      for (const row of document.querySelectorAll('tr[data-provider-slug]')) {
        const result = row.querySelector('.feedback');
        if (!result) continue;
        // A dismissed result must not reveal an earlier update for the same slug.
        const item = updateEntries.find(entry => entry.slug === row.dataset.providerSlug);
        if (!item || item.closed) result.replaceChildren();
        else result.innerHTML = activityFeedback(item);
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

    function renderActivity() {
      const filter = byId('activity-filter').value;
      const visible = updateEntries.filter(row => filter === 'all' || row.state === filter);
      if (byId('tab-activity').classList.contains('active')) {
        visible.forEach(row => { row.seen = true; });
      }
      const list = byId('activity-list');
      const expanded = Array.from(list.querySelectorAll('details[open]'), el => el.id);
      const focused = list.contains(document.activeElement) ? document.activeElement.closest('details')?.id : '';
      const clear = byId('activity-clear');
      clear.disabled = !updateEntries.some(row => row.state !== 'running');
      clear.innerHTML = icon('trash-2', 15) + '清空记录';
      byId('activity-total').textContent = visible.length + ' 条';
      list.innerHTML = visible.length ? visible.map(activityRow).join('') :
        '<div class="activity-empty">' + icon('history', 32) + '<strong>' +
        (updateEntries.length ? '暂无符合条件的记录' : '还没有更新记录') +
        '</strong><p class="activity-subtitle">' + (updateEntries.length ? '换个状态查看其他更新。' : '添加或更新订阅后，在这里查看进度和结果。') + '</p></div>';
      for (const id of expanded) {
        const item = byId(id);
        if (item) item.open = true;
      }
      if (focused) byId(focused)?.querySelector('summary')?.focus({preventScroll:true});
      renderActivityNotice();
    }

    async function clearActivity() {
      if (!await ask('清空更新记录','清空本页所有已结束的更新记录？进行中的任务和历史版本不受影响。','清空记录',true)) return;
      updateEntries = updateEntries.filter(row => row.state === 'running');
      byId('activity-live').textContent = '';
      byId('activity-filter').value = 'all';
      renderActivity();
    }

    function resetActivity() {
      clearInterval(updateTimer);
      updateTimer = null;
      updateEntries = [];
      byId('activity-live').textContent = '';
      byId('activity-filter').value = 'all';
      renderActivity();
    }
`;

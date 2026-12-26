import { svg } from "./icons.ts";
import { sheetHeading } from "./workspace.ts";

export const edgeHtml = `
    <div class="tab-content" id="tab-edge">
      <section class="card edge-overview" aria-label="路由器节点优选状态">
        <div class="edge-card-head">
          <div class="edge-head-copy">
            <span class="tile">${svg("sliders", 20)}</span>
            <div class="edge-head-text">
              <div class="edge-title-row">
                <h2>路由器线上状态</h2>
                <span id="edge-conn-pill" class="edge-pill">检测中</span>
              </div>
              <p id="edge-live-meta" class="edge-submeta">正在连接家里 iStoreOS 节点优选服务…</p>
            </div>
          </div>
          <button id="edge-refresh-btn" type="button" class="icon-btn" title="刷新状态" aria-label="刷新节点优选状态" onclick="loadEdgeStatus()">${svg("refresh-cw", 17)}</button>
        </div>
        <div id="edge-kpis" class="edge-kpis">
          <div class="edge-kpi">
            <span class="edge-kpi-k">Edge 01</span>
            <strong id="edge-kpi-01" class="edge-kpi-v">—</strong>
            <span class="edge-kpi-s">主力低倍率</span>
          </div>
          <div class="edge-kpi">
            <span class="edge-kpi-k">Edge 02</span>
            <strong id="edge-kpi-02" class="edge-kpi-v">—</strong>
            <span class="edge-kpi-s">流媒体无广</span>
          </div>
          <div class="edge-kpi">
            <span class="edge-kpi-k">Edge 03</span>
            <strong id="edge-kpi-03" class="edge-kpi-v">—</strong>
            <span id="edge-kpi-03-sub" class="edge-kpi-s">AI 纯净线路</span>
          </div>
        </div>
        <div id="edge-banner" class="edge-banner" hidden role="status" aria-live="polite"></div>
      </section>

      <section class="card edge-checklist" aria-label="候选变更清单与发布审批">
        <div class="edge-toolbar">
          <div class="edge-toolbar-main">
            <select id="edge-run-select" aria-label="选择检测记录" onchange="selectEdgeRun(this.value)">
              <option value="">暂无检测记录</option>
            </select>
          </div>
          <div class="edge-toolbar-side">
            <span id="edge-run-pill" class="edge-pill" hidden></span>
            <button id="edge-report-btn" type="button" class="btn btn-outline" onclick="openEdgeReport()" disabled>${svg("file-text", 15)}完整报告</button>
          </div>
        </div>
        <div id="edge-run-summary" class="edge-run-summary" hidden></div>
        <div id="edge-run-diagnosis" class="edge-diag-wrap" hidden></div>
        <div id="edge-routes-list">
          <div class="empty">加载中...</div>
        </div>
        <div id="edge-publish-bar" class="edge-publish-bar" hidden>
          <p id="edge-publish-note" class="edge-publish-note"></p>
          <button id="edge-publish-btn" type="button" class="btn btn-primary" onclick="publishSelectedEdgeRun()" disabled>确认发布到 main</button>
        </div>
      </section>
    </div>

    <div id="edge-report-modal" class="modal-overlay">
      <div class="modal">
        ${sheetHeading("完整检测报告", "file-text", "edge-report-title")}
        <div class="sheet-body">
          <pre id="edge-report-body" class="edge-report-pre"></pre>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-outline" onclick="dismissModal()">关闭</button>
          <button id="edge-report-copy" type="button" class="btn btn-primary" onclick="copyEdgeReport()" disabled>${svg("copy", 16)}复制报告</button>
        </div>
      </div>
    </div>`;

export const edgeScript = String.raw`
    let edgeLoaded = false;
    let edgeStatus = null;
    let edgeStatusFetchedAt = 0;
    let edgeSelectedRunId = '';
    let edgeSelectedRun = null;
    let edgePollTimer = null;
    let edgeTickTimer = null;
    let edgeStatusRequest = 0;
    let edgeRunRequest = 0;
    let edgeActionBusy = false;
    let edgeReportCache = '';
    let edgeLastJobId = '';
    let edgeLastJobStatus = '';
    let edgeInspectDismissed = false;
    let edgeDiagnosisPayload = '';

    const edgeActionLabels = {
      probe: '全量检测',
      reuse: '更新规则',
      'sync-main': '更新主配置',
      inspect: '漂移巡检',
      publish: '发布到 main',
    };

    const edgeCategoryMeta = {
      network: { label: '网络波动', tone: 'warn' },
      config: { label: '规则或配置问题', tone: 'bad' },
      code: { label: '程序内部异常', tone: 'bad' },
    };

    function edgeFormatDuration(ms) {
      const sec = Math.max(0, Math.floor(ms / 1000));
      if (sec < 60) return sec + ' 秒';
      return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒';
    }

    function edgeFormatWhen(value) {
      if (!value || isNaN(Date.parse(value))) return '—';
      const [d, t] = fmtTime(value);
      const when = new Date(value);
      const today = new Date();
      const yesterday = new Date();
      yesterday.setDate(today.getDate() - 1);
      const day =
        when.toDateString() === today.toDateString()
          ? '今天'
          : when.toDateString() === yesterday.toDateString()
            ? '昨天'
            : d.replaceAll('-', '/');
      return day + ' ' + t;
    }

    function edgeShortRunLabel(run) {
      const state = run.isPublished
        ? '已上线'
        : !run.validationOk || run.planStatus === 'blocked'
          ? '已拦截'
          : run.previewOnly
            ? '仅预览'
            : run.planStatus === 'degraded'
              ? '降级可发'
              : '待审核';
      const tail = run.runId.length > 10 ? '#' + run.runId.slice(-8) : run.runId;
      return edgeFormatWhen(run.createdAt) + ' · ' + state + ' · ' + tail;
    }

    function setEdgePill(el, text, tone = '') {
      if (!el) return;
      el.textContent = text;
      el.className = 'edge-pill' + (tone ? ' tone-' + tone : '');
    }

    function edgeCooldownRemainingMs(field) {
      const guard = edgeStatus?.probeGuard;
      if (!guard || typeof guard[field] !== 'number' || guard[field] <= 0) return 0;
      const elapsed = edgeStatusFetchedAt ? Math.max(0, Date.now() - edgeStatusFetchedAt) : 0;
      return Math.max(0, guard[field] - elapsed);
    }

    function edgeFormatHoursOrMins(ms) {
      const mins = Math.max(1, Math.ceil(ms / 60000));
      if (mins < 60) return mins + ' 分钟';
      const hours = Math.floor(mins / 60);
      const remMins = mins % 60;
      return remMins ? hours + ' 小时 ' + remMins + ' 分' : hours + ' 小时';
    }

    function updateEdgeButtons() {
      const running = edgeStatus?.job?.status === 'running' || edgeActionBusy;
      const guard = edgeStatus?.probeGuard;
      const globalCdMs = edgeCooldownRemainingMs('globalCooldownRemainingMs');
      const flowerCdMs = edgeCooldownRemainingMs('flowerCooldownRemainingMs');
      const immCdMs = edgeCooldownRemainingMs('immCooldownRemainingMs');
      const bothBlocked =
        Boolean(guard) &&
        (guard.flowerProbeEnabled === false || flowerCdMs > 0) &&
        (guard.immProbeEnabled === false || immCdMs > 0);
      const bothWaitMs = bothBlocked
        ? Math.min(flowerCdMs || Infinity, immCdMs || Infinity)
        : 0;
      for (const id of ['edge-reuse-btn', 'edge-inspect-btn']) {
        const btn = byId(id);
        if (btn) btn.disabled = running;
      }
      const probeBtn = byId('edge-probe-btn');
      if (probeBtn) {
        probeBtn.disabled = running || globalCdMs > 0 || bothBlocked;
        if (globalCdMs > 0 && !running) {
          const mins = Math.max(1, Math.ceil(globalCdMs / 60000));
          probeBtn.innerHTML = icon('refresh-cw', 16) + '冷却中 · ' + mins + ' 分';
          probeBtn.title = '防风控防误触冷却中，还需等待约 ' + mins + ' 分钟；仅改规则请点「更新规则」';
        } else if (bothBlocked && !running) {
          const waitText =
            Number.isFinite(bothWaitMs) && bothWaitMs > 0
              ? edgeFormatHoursOrMins(bothWaitMs)
              : '冷却期';
          probeBtn.innerHTML = icon('refresh-cw', 16) + '冷却中 · ' + waitText;
          probeBtn.title = '全局 24 小时防风控冷却保护中（剩余约 ' + waitText + '）；仅改规则请点「更新规则」';
        } else {
          probeBtn.innerHTML = icon('refresh-cw', 16) + '全量检测';
          probeBtn.title = '在家里路由器直连测速并生成最新优选清单（全局 24h 冷却 + 15m 防误触保护）';
        }
      }
      const pub = byId('edge-publish-btn');
      if (pub) {
        const can = Boolean(edgeSelectedRun && edgeSelectedRun.canPublish && !running);
        pub.disabled = !can;
        pub.textContent =
          edgeStatus?.job?.status === 'running' && edgeStatus?.job?.action === 'publish'
            ? '正在发布验收…'
            : '确认发布到 main';
      }
    }

    function stopEdgeTimers() {
      if (edgePollTimer) {
        clearTimeout(edgePollTimer);
        edgePollTimer = null;
      }
      if (edgeTickTimer) {
        clearInterval(edgeTickTimer);
        edgeTickTimer = null;
      }
    }

    function startEdgeTick() {
      if (edgeTickTimer) return;
      edgeTickTimer = setInterval(() => {
        const el = byId('edge-job-elapsed');
        const started = edgeStatus?.job?.startedAt;
        if (!el || !started || edgeStatus?.job?.status !== 'running') {
          if (edgeTickTimer) {
            clearInterval(edgeTickTimer);
            edgeTickTimer = null;
          }
          return;
        }
        el.textContent = edgeFormatDuration(Date.now() - Date.parse(started));
      }, 1000);
    }

    function scheduleEdgePoll() {
      if (edgePollTimer) clearTimeout(edgePollTimer);
      edgePollTimer = setTimeout(() => {
        edgePollTimer = null;
        if (loggedIn && byId('tab-edge')) {
          loadEdgeStatus({ silent: true });
        }
      }, 2500);
    }

    function renderEdgeDiagnosisCard(diag, extraTitle = '') {
      if (!diag) return '';
      const meta = edgeCategoryMeta[diag.category] || { label: '异常阻断', tone: 'bad' };
      const bodyText = diag.suggestion || diag.explanation || '';
      const items = Array.isArray(diag.evidence) && diag.evidence.length
        ? diag.evidence
        : Array.isArray(diag.nextActions)
          ? diag.nextActions
          : [];
      const rawText = diag.diagnosticBundle || diag.copyText || '';
      edgeDiagnosisPayload = rawText;
      return (
        '<div class="edge-diag tone-' + meta.tone + '">' +
        '<div class="edge-diag-top">' +
        '<span class="edge-pill tone-' + meta.tone + '">' + esc(meta.label) + '</span>' +
        '<strong>' + esc(extraTitle || diag.headline || '任务未通过校验') + '</strong>' +
        '</div>' +
        (bodyText ? '<p class="edge-diag-body">' + esc(bodyText) + '</p>' : '') +
        (items.length
          ? '<ul class="edge-diag-list">' +
            items.map((item) => '<li>' + esc(item) + '</li>').join('') +
            '</ul>'
          : '') +
        '<div class="edge-diag-foot">' +
        '<span class="mono edge-diag-code">' + esc(diag.code || 'ERROR') + '</span>' +
        (rawText
          ? '<button type="button" class="btn btn-outline edge-copy-diag" onclick="copyEdgeDiagnosis()">' +
            icon('copy', 15) + '复制脱敏诊断包</button>'
          : '') +
        '</div></div>'
      );
    }

    async function copyEdgeDiagnosis() {
      if (!edgeDiagnosisPayload) return;
      try {
        await navigator.clipboard.writeText(edgeDiagnosisPayload);
        showToast('脱敏诊断包已复制', 'ok');
      } catch {
        byId('manual-copy').querySelector('h3').textContent = '手动复制脱敏诊断包';
        byId('copy-text').value = edgeDiagnosisPayload;
        byId('manual-copy').classList.add('show');
      }
    }

    function dismissEdgeInspect() {
      edgeInspectDismissed = true;
      renderEdgeOverview();
    }

    function renderEdgeOverview() {
      const connPill = byId('edge-conn-pill');
      const liveMeta = byId('edge-live-meta');
      const banner = byId('edge-banner');
      if (!connPill || !liveMeta || !banner) return;

      if (!edgeStatus) {
        setEdgePill(connPill, '连接异常', 'bad');
        byId('edge-kpi-01').textContent = '—';
        byId('edge-kpi-02').textContent = '—';
        byId('edge-kpi-03').textContent = '—';
        byId('edge-kpi-03-sub').textContent = '高纯净与地区防抖';
        updateEdgeButtons();
        return;
      }

      const job = edgeStatus.job;
      const running = job?.status === 'running';
      if (running) {
        setEdgePill(connPill, (edgeActionLabels[job.action] || '任务') + '中', 'accent');
      } else {
        setEdgePill(connPill, '路由器已连接', 'ok');
      }

      const lv = edgeStatus.lastVerified;
      const receipt = edgeStatus.latestReceipt;
      const metaParts = [];
      if (receipt?.acceptedAt) metaParts.push('最近发布 ' + edgeFormatWhen(receipt.acceptedAt));
      else if (lv?.verifiedAt) metaParts.push('最近验证 ' + edgeFormatWhen(lv.verifiedAt));
      else metaParts.push('尚未有线上发布记录');
      if (lv?.mainVersion) {
        const shortVer = lv.mainVersion.length > 16 ? lv.mainVersion.slice(-8) : lv.mainVersion;
        metaParts.push('main #' + shortVer);
      }
      const guard = edgeStatus.probeGuard;
      if (guard) {
        const flowerCdMs = edgeCooldownRemainingMs('flowerCooldownRemainingMs');
        const immCdMs = edgeCooldownRemainingMs('immCooldownRemainingMs');
        if (flowerCdMs > 0 && immCdMs > 0) {
          metaParts.push('全局冷却剩余 ' + edgeFormatHoursOrMins(Math.min(flowerCdMs, immCdMs)));
        } else if (guard.immProbeEnabled === false) {
          metaParts.push('IMM 静默保护（0 探测）');
        } else if (immCdMs > 0) {
          metaParts.push('IMM 冷却剩余 ' + edgeFormatHoursOrMins(immCdMs));
        } else if (flowerCdMs > 0) {
          metaParts.push('Flower 冷却剩余 ' + edgeFormatHoursOrMins(flowerCdMs));
        } else {
          metaParts.push('全局防风控已开启');
        }
      }
      if (edgeStatus.demoMode) metaParts.push('演示');
      liveMeta.textContent = metaParts.join(' · ');

      const counts = lv?.counts;
      byId('edge-kpi-01').textContent = counts ? counts.edge01 + ' 节点' : '—';
      byId('edge-kpi-02').textContent = counts ? counts.edge02 + ' 节点' : '—';
      byId('edge-kpi-03').textContent = counts ? counts.edge03 + ' 节点' : '—';
      byId('edge-kpi-03-sub').textContent = lv?.primaryCountry
        ? 'AI · 主选 ' + lv.primaryCountry
        : 'AI 纯净线路';

      if (running) {
        const label = edgeActionLabels[job.action] || '后台任务';
        const elapsed = job.startedAt
          ? edgeFormatDuration(Date.now() - Date.parse(job.startedAt))
          : '0 秒';
        banner.hidden = false;
        banner.innerHTML =
          '<div class="edge-running">' +
          '<span class="edge-spin" aria-hidden="true">' + icon('loader-circle', 18) + '</span>' +
          '<div class="edge-running-copy">' +
          '<strong>正在路由器执行：' + esc(label) + '</strong>' +
          '<span>已耗时 <b id="edge-job-elapsed" class="mono">' + esc(elapsed) + '</b> · 走 iStoreOS 直连通道，可随时切换页面</span>' +
          '</div></div>';
        startEdgeTick();
      } else if (job?.status === 'failed' && job.diagnosis) {
        banner.hidden = false;
        banner.innerHTML = renderEdgeDiagnosisCard(job.diagnosis);
      } else if (job?.status === 'succeeded' && job.action === 'inspect' && !edgeInspectDismissed) {
        const report = job.inspectReport;
        const ok = report && report.ok === true;
        banner.hidden = false;
        banner.innerHTML =
          '<div class="edge-inspect-strip tone-' + (ok ? 'ok' : 'warn') + '">' +
          '<div>' +
          '<strong>' + esc(job.message || (ok ? '漂移巡检正常' : '发现机场节点变动')) + '</strong>' +
          (job.finishedAt ? '<span class="edge-submeta"> · ' + esc(edgeFormatWhen(job.finishedAt)) + '</span>' : '') +
          '</div>' +
          '<button type="button" class="icon-btn" aria-label="收起巡检提示" onclick="dismissEdgeInspect()">' + icon('x', 15) + '</button>' +
          '</div>';
      } else {
        banner.hidden = true;
        banner.textContent = '';
      }

      updateEdgeButtons();
    }

    function renderEdgeRunDetail() {
      const pill = byId('edge-run-pill');
      const summary = byId('edge-run-summary');
      const diagWrap = byId('edge-run-diagnosis');
      const list = byId('edge-routes-list');
      const pubBar = byId('edge-publish-bar');
      const pubNote = byId('edge-publish-note');
      const reportBtn = byId('edge-report-btn');
      if (!list || !summary || !diagWrap || !pubBar) return;

      const run = edgeSelectedRun;
      if (!run) {
        if (pill) pill.hidden = true;
        summary.hidden = true;
        diagWrap.hidden = true;
        pubBar.hidden = true;
        if (reportBtn) reportBtn.disabled = true;
        const runs = edgeStatus?.runs || [];
        list.innerHTML = edgeStatus
          ? '<div class="empty"><strong>' +
            (runs.length ? '正在读取检测清单…' : '还没有优选检测记录') +
            '</strong>' +
            (!runs.length
              ? '<p class="edge-empty-hint">点击右上角「全量检测」即可在路由器上测速生成待审核变更清单。</p>'
              : '') +
            '</div>'
          : '<div class="empty"><strong>无法连接路由器节点优选服务</strong><p class="edge-empty-hint">请确认 iStoreOS 上 edge-console 容器与 Cloudflare 隧道处于运行状态，然后重试。</p><button type="button" class="btn btn-outline" onclick="loadEdgeStatus()">重新连接</button></div>';
        updateEdgeButtons();
        return;
      }

      if (reportBtn) reportBtn.disabled = false;
      if (pill) {
        pill.hidden = false;
        if (run.isPublished) setEdgePill(pill, '已发布上线', 'ok');
        else if (!run.validationOk || run.planStatus === 'blocked') setEdgePill(pill, '已拦截', 'bad');
        else if (run.previewOnly) setEdgePill(pill, '仅预览', 'muted');
        else if (run.planStatus === 'degraded') setEdgePill(pill, '降级可发布', 'warn');
        else setEdgePill(pill, '待审核发布', 'accent');
      }

      const totalAdded = run.edges.reduce((n, e) => n + (e.addedNodes?.length || 0), 0);
      const totalRemoved = run.edges.reduce((n, e) => n + (e.removedNodes?.length || 0), 0);
      const modeLabel = run.mode === 'reuse' ? '更新规则（复用已验节点）' : '全量探针实测';
      const valLabel = run.validationOk
        ? '三层校验通过'
        : '校验拦截 ' + (run.validationIssues?.length || 1) + ' 项';
      const probeSummary =
        run.probeStats && run.probeStats.attempted > 0
          ? '探针 ' + run.probeStats.succeeded + '/' + run.probeStats.attempted + ' 通过'
          : run.mode === 'reuse'
            ? '沿用上次实测节点'
            : '无探针记录';
      const diffSummary = run.isPublished
        ? '当前已是线上生效版本'
        : totalAdded || totalRemoved
          ? '预计替换：+' + totalAdded + ' 新增 / -' + totalRemoved + ' 移出'
          : '节点清单较线上无变动（仅同步规则）';

      summary.hidden = false;
      summary.innerHTML =
        '<span class="edge-meta-chip">' + esc(modeLabel) + '</span>' +
        '<span class="edge-meta-chip ' + (run.validationOk ? 'tone-ok' : 'tone-bad') + '">' + esc(valLabel) + '</span>' +
        '<span class="edge-meta-chip">' + esc(probeSummary) + '</span>' +
        '<span class="edge-meta-chip edge-meta-diff">' + esc(diffSummary) + '</span>';

      if (run.diagnosis && (!run.validationOk || run.planStatus === 'blocked' || run.planStatus === 'degraded')) {
        diagWrap.hidden = false;
        diagWrap.innerHTML = renderEdgeDiagnosisCard(run.diagnosis);
      } else {
        diagWrap.hidden = true;
        diagWrap.textContent = '';
      }

      const routeLabels = { edge01: '01', edge02: '02', edge03: '03' };
      list.innerHTML =
        '<div class="edge-routes">' +
        run.edges
          .map((edge) => {
            const added = edge.addedNodes || [];
            const removed = edge.removedNodes || [];
            const changeBadge = edge.frozen
              ? '<span class="edge-pill tone-warn">冻结沿用</span>'
              : edge.degraded
                ? '<span class="edge-pill tone-warn">已降级</span>'
                : run.isPublished
                  ? '<span class="edge-pill tone-ok">已生效</span>'
                  : added.length || removed.length
                    ? '<span class="edge-pill tone-accent">+' + added.length + ' / -' + removed.length + '</span>'
                    : '<span class="edge-pill">无变动</span>';

            const diffHtml =
              !run.isPublished && (added.length || removed.length)
                ? '<div class="edge-diff-rows">' +
                  (added.length
                    ? '<div class="edge-diff-line is-add"><b>+ 新增</b><span>' +
                      added.map((n) => '<code>' + esc(n) + '</code>').join('') +
                      '</span></div>'
                    : '') +
                  (removed.length
                    ? '<div class="edge-diff-line is-del"><b>- 移出</b><span>' +
                      removed.map((n) => '<code>' + esc(n) + '</code>').join('') +
                      '</span></div>'
                    : '') +
                  '</div>'
                : '';

            const groupSummary = (edge.groups || [])
              .map((g) => g.label + ' ' + g.nodes.length)
              .concat(edge.metaLines || [])
              .join(' · ');

            const groupsBody = (edge.groups || [])
              .map(
                (g) =>
                  '<div class="edge-group-block">' +
                  '<div class="edge-group-head"><span>' + esc(g.label) + '</span><small class="mono">' + g.nodes.length + '</small></div>' +
                  '<div class="edge-node-chips">' +
                  g.nodes.map((n) => '<span class="edge-node-chip">' + esc(n) + '</span>').join('') +
                  '</div></div>'
              )
              .join('');

            return (
              '<article class="edge-route">' +
              '<div class="edge-route-head">' +
              '<div class="edge-route-id">' +
              '<span class="edge-num mono">' + (routeLabels[edge.edge] || '—') + '</span>' +
              '<div><strong>' + esc(edge.title) + '</strong><p>' + esc(edge.subtitle) + '</p></div>' +
              '</div>' +
              '<div class="edge-route-stat">' +
              '<span class="mono edge-node-total">' + edge.effectiveNodes + ' 节点</span>' +
              changeBadge +
              '</div></div>' +
              diffHtml +
              '<details class="edge-groups">' +
              '<summary>' + icon('chevron-right', 15) + '<span>' + esc(groupSummary || '查看节点分组明细') + '</span></summary>' +
              '<div class="edge-groups-body">' + (groupsBody || '<p class="edge-submeta">暂无节点</p>') + '</div>' +
              '</details></article>'
            );
          })
          .join('') +
        '</div>';

      pubBar.hidden = false;
      if (run.isPublished) {
        pubNote.textContent = '该记录已是当前线上生效版本，客户端下次更新 main 即可自动拉取。';
      } else if (!run.validationOk || run.planStatus === 'blocked') {
        pubNote.textContent = '该记录未通过三层安全校验，已阻止发布，线上 main 配置未受影响。';
      } else if (run.previewOnly) {
        pubNote.textContent = '此记录为离线预览模式，不可直接发布，请执行「全量检测」或「更新规则」。';
      } else {
        pubNote.textContent = '审阅上方变更清单无误后即可发布到 main 配置（对小火箭完全无影响）。';
      }
      updateEdgeButtons();
    }

    async function selectEdgeRun(runId) {
      if (!loggedIn || !runId) return;
      const generation = sessionGeneration;
      const req = ++edgeRunRequest;
      const res = await api('/api/edge/runs/' + encodeURIComponent(runId));
      if (!loggedIn || generation !== sessionGeneration || req !== edgeRunRequest) return;
      if (!res?.ok || !res.run) {
        showToast(res?.error?.message || '读取检测详情失败', 'error');
        const sel = byId('edge-run-select');
        if (sel && edgeSelectedRunId) sel.value = edgeSelectedRunId;
        return;
      }
      edgeSelectedRunId = runId;
      edgeSelectedRun = res.run;
      const sel = byId('edge-run-select');
      if (sel) sel.value = runId;
      renderEdgeRunDetail();
    }

    async function loadEdgeStatus(options = {}) {
      if (!loggedIn || !byId('tab-edge')) return;
      const generation = sessionGeneration;
      const req = ++edgeStatusRequest;
      const refreshBtn = byId('edge-refresh-btn');
      if (refreshBtn && !options.silent) refreshBtn.disabled = true;
      const res = await api('/api/edge/status');
      if (!loggedIn || generation !== sessionGeneration || req !== edgeStatusRequest) return;
      if (refreshBtn) refreshBtn.disabled = false;

      if (!res?.ok) {
        edgeStatus = null;
        edgeSelectedRun = null;
        edgeSelectedRunId = '';
        stopEdgeTimers();
        byId('edge-live-meta').textContent = res?.error?.message || '连接路由器服务失败';
        renderEdgeOverview();
        renderEdgeRunDetail();
        return;
      }

      edgeLoaded = true;
      edgeStatus = res;
      edgeStatusFetchedAt = Date.now();
      const job = res.job;
      if (job && (job.id !== edgeLastJobId || job.status !== edgeLastJobStatus)) {
        const prevRunning = edgeLastJobStatus === 'running';
        edgeLastJobId = job.id;
        edgeLastJobStatus = job.status;
        if (job.action === 'inspect' && job.status === 'running') edgeInspectDismissed = false;
        if (prevRunning && job.status === 'succeeded') {
          showToast(job.message || '后台任务已完成', 'ok');
          if (job.action === 'publish') {
            providersLoaded = false;
            invalidateSecondaryViews();
          }
          if (job.runId) edgeSelectedRunId = job.runId;
        } else if (prevRunning && job.status === 'failed') {
          showToast(job.message || '后台任务未通过校验', 'error');
          if (job.runId) edgeSelectedRunId = job.runId;
        }
      }

      const runs = Array.isArray(res.runs) ? res.runs : [];
      const sel = byId('edge-run-select');
      if (sel) {
        sel.innerHTML = runs.length
          ? runs
              .map((r) => '<option value="' + esc(r.runId) + '">' + esc(edgeShortRunLabel(r)) + '</option>')
              .join('')
          : '<option value="">暂无检测记录</option>';
      }

      renderEdgeOverview();

      const nextRunId =
        edgeSelectedRunId && runs.some((r) => r.runId === edgeSelectedRunId)
          ? edgeSelectedRunId
          : runs[0]?.runId || '';
      if (nextRunId) {
        if (sel) sel.value = nextRunId;
        await selectEdgeRun(nextRunId);
      } else {
        edgeSelectedRunId = '';
        edgeSelectedRun = null;
        renderEdgeRunDetail();
      }

      if (res.job?.status === 'running') scheduleEdgePoll();
      else stopEdgeTimers();
    }

    async function triggerEdgeJob(action) {
      if (!loggedIn || edgeActionBusy) return;
      const label = edgeActionLabels[action] || action;
      const guard = edgeStatus?.probeGuard;
      if (action === 'probe') {
        const globalCdMs = edgeCooldownRemainingMs('globalCooldownRemainingMs');
        if (globalCdMs > 0) {
          showToast('防风控防误触冷却中，还需等待约 ' + edgeFormatHoursOrMins(globalCdMs) + '；仅改规则请点「更新规则」', 'error');
          return;
        }
        if (guard) {
          const flowerCdMs = edgeCooldownRemainingMs('flowerCooldownRemainingMs');
          const immCdMs = edgeCooldownRemainingMs('immCooldownRemainingMs');
          const flowerBlocked = guard.flowerProbeEnabled === false || flowerCdMs > 0;
          const immBlocked = guard.immProbeEnabled === false || immCdMs > 0;
          if (flowerBlocked && immBlocked) {
            const waitMs = Math.min(flowerCdMs || Infinity, immCdMs || Infinity);
            const waitText =
              Number.isFinite(waitMs) && waitMs > 0
                ? edgeFormatHoursOrMins(waitMs)
                : '冷却结束';
            showToast('全局 24 小时防风控冷却保护中（剩余约 ' + waitText + '）；仅改规则请点「更新规则」', 'error');
            return;
          }
        }
      }
      let probeHint = '将在家里路由器上直连测速筛选节点，耗时约 1–3 分钟。生成待审核清单后，需你确认才会发布到 main。';
      if (action === 'probe' && guard) {
        const flowerCdMs = edgeCooldownRemainingMs('flowerCooldownRemainingMs');
        const immCdMs = edgeCooldownRemainingMs('immCooldownRemainingMs');
        if (guard.immProbeEnabled === false) {
          probeHint =
            'IMM 静默保护已开启（0 连接）：本次仅在路由器直连测速 Flower 节点，IMM 兜底分组自动沿用已验证或白名单节点。\n耗时约 1–2 分钟，生成清单后需你确认才发布；如只改了规则请直接点「更新规则」。';
        } else if (immCdMs > 0) {
          probeHint =
            'IMM 处于 ' + guard.immCooldownHours + ' 小时冷却期内（剩余约 ' + edgeFormatHoursOrMins(immCdMs) + '）：本次将自动跳过 IMM，仅测速 Flower 节点。\n如只改了规则请直接点「更新规则」。';
        } else if (flowerCdMs > 0) {
          probeHint =
            'Flower 处于 ' + guard.flowerCooldownHours + ' 小时冷却期内（剩余约 ' + edgeFormatHoursOrMins(flowerCdMs) + '）：本次将自动跳过 Flower，仅测速 IMM 节点。\n如只改了规则请直接点「更新规则」。';
        } else {
          probeHint =
            '将在家里路由器直连测速 Flower 与 IMM（全局 24h 冷却 + 15m 防误触 + ≥60m 缓存 + 节点随机间隔保护），耗时约 2–3 分钟。\n生成清单后需你确认才发布；如只改了规则请直接点「更新规则」。';
        }
        if (guard.lastProbeAt) {
          probeHint += '\n上次测速：' + edgeFormatWhen(guard.lastProbeAt);
        }
      }
      const hint =
        action === 'probe'
          ? probeHint
          : action === 'reuse'
            ? '将沿用上次已验证节点，仅拉取最新规则重新生成候选清单（约 5–10 秒）。'
            : '仅巡检机场节点是否有改名或删减，不触发测速，也不会改动线上配置。';
      if (action === 'probe' && !await ask('开始全量检测', hint, '开始检测')) return;
      if (!loggedIn) return;
      const generation = sessionGeneration;
      edgeActionBusy = true;
      edgeInspectDismissed = false;
      updateEdgeButtons();
      try {
        const res = await api('/api/edge/jobs', {
          method: 'POST',
          body: JSON.stringify({ action }),
        });
        if (!loggedIn || generation !== sessionGeneration) return;
        if (!res?.ok) {
          showToast(res?.error?.message || label + '启动失败', 'error');
          if (res?.probeGuard && edgeStatus) {
            edgeStatus.probeGuard = res.probeGuard;
            edgeStatusFetchedAt = Date.now();
            renderEdgeOverview();
          }
          return;
        }
        showToast('已在路由器启动：' + label, 'ok');
        await loadEdgeStatus({ silent: true });
      } finally {
        if (generation === sessionGeneration) {
          edgeActionBusy = false;
          updateEdgeButtons();
        }
      }
    }

    async function publishSelectedEdgeRun() {
      const run = edgeSelectedRun;
      if (!loggedIn || !run || !run.canPublish || edgeActionBusy) return;
      const added = run.edges.reduce((n, e) => n + (e.addedNodes?.length || 0), 0);
      const removed = run.edges.reduce((n, e) => n + (e.removedNodes?.length || 0), 0);
      const summary =
        '将记录 ' + run.runId + ' 发布到统一订阅中心 main 配置' +
        (added || removed ? '（+' + added + ' 新增 / -' + removed + ' 移出）' : '（节点清单无变动）') +
        '。\n发布完成后将自动做读回验收，小火箭配置不受影响。';
      if (!await ask('确认发布到 main', summary, '确认发布')) return;
      if (!loggedIn) return;

      const generation = sessionGeneration;
      edgeActionBusy = true;
      updateEdgeButtons();
      try {
        const res = await api('/api/edge/runs/' + encodeURIComponent(run.runId) + '/publish', {
          method: 'POST',
          body: JSON.stringify({ async: true }),
        });
        if (!loggedIn || generation !== sessionGeneration) return;
        if (!res?.ok) {
          showToast(res?.error?.message || '发布请求未成功', 'error');
          if (res?.diagnosis && edgeSelectedRun) {
            edgeSelectedRun.diagnosis = res.diagnosis;
            renderEdgeRunDetail();
          }
          return;
        }
        showToast('已提交发布任务，正在路由器执行并读回验收…', 'ok');
        await loadEdgeStatus({ silent: true });
      } finally {
        if (generation === sessionGeneration) {
          edgeActionBusy = false;
          updateEdgeButtons();
        }
      }
    }

    async function openEdgeReport() {
      const run = edgeSelectedRun;
      if (!loggedIn || !run) return;
      const generation = sessionGeneration;
      const body = byId('edge-report-body');
      const copyBtn = byId('edge-report-copy');
      edgeReportCache = '';
      if (copyBtn) copyBtn.disabled = true;
      byId('edge-report-title').textContent = '检测报告 · ' + run.runId;
      body.textContent = '正在读取完整报告…';
      byId('edge-report-modal').classList.add('show');
      const res = await api('/api/edge/runs/' + encodeURIComponent(run.runId) + '/report');
      if (!loggedIn || generation !== sessionGeneration) return;
      if (!res?.ok || typeof res.reportMd !== 'string') {
        body.textContent = res?.error?.message || '读取报告失败，请稍后重试。';
        return;
      }
      edgeReportCache = res.reportMd;
      body.textContent = res.reportMd;
      if (copyBtn) copyBtn.disabled = false;
    }

    async function copyEdgeReport() {
      if (!edgeReportCache) return;
      try {
        await navigator.clipboard.writeText(edgeReportCache);
        showToast('完整报告已复制', 'ok');
      } catch {
        byId('manual-copy').querySelector('h3').textContent = '手动复制检测报告';
        byId('copy-text').value = edgeReportCache;
        byId('manual-copy').classList.add('show');
      }
    }

    function resetEdge() {
      stopEdgeTimers();
      ++edgeStatusRequest;
      ++edgeRunRequest;
      edgeLoaded = false;
      edgeStatus = null;
      edgeStatusFetchedAt = 0;
      edgeSelectedRunId = '';
      edgeSelectedRun = null;
      edgeActionBusy = false;
      edgeReportCache = '';
      edgeLastJobId = '';
      edgeLastJobStatus = '';
      edgeInspectDismissed = false;
      edgeDiagnosisPayload = '';
      const list = byId('edge-routes-list');
      if (list) list.textContent = '';
      const banner = byId('edge-banner');
      if (banner) {
        banner.hidden = true;
        banner.textContent = '';
      }
    }
`;

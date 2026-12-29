import { svg } from "./icons.ts";

export const edgeHtml = `
    <div id="edge-modal" class="modal-overlay">
      <div class="modal modal-lg edge-dialog">
        <div class="sheet-heading edge-sheet-head">
          <span class="tile">${svg("sliders", 19)}</span>
          <div class="edge-sheet-title">
            <h3 id="edge-modal-title">节点优选</h3>
            <span id="edge-conn-pill" class="edge-pill">检测中</span>
          </div>
          <div class="edge-sheet-tools">
            <button id="edge-refresh-btn" type="button" class="icon-btn" title="刷新状态" aria-label="刷新节点优选状态" onclick="loadEdgeStatus({ force: true })">${svg("refresh-cw", 17)}</button>
            <button class="icon-btn" aria-label="关闭" onclick="dismissModal()" type="button">${svg("x")}</button>
          </div>
        </div>
        <div class="sheet-body edge-sheet-body">
          <section class="edge-overview" aria-label="路由器线上状态">
            <div class="edge-overview-head">
              <div class="edge-overview-copy">
                <h4>路由器线上状态</h4>
                <p id="edge-live-meta" class="edge-submeta">正在连接家里路由器…</p>
              </div>
              <div class="edge-actions-group">
                <button id="edge-reuse-btn" type="button" class="btn btn-outline" onclick="triggerEdgeJob('reuse')" title="沿用上次已验证节点，拉取最新规则生成待审核清单（0 探测）">${svg("file-text", 15)}更新配置</button>
                <button id="edge-probe-btn" type="button" class="btn btn-primary" onclick="triggerEdgeJob('probe')" title="在家里路由器直连测速并生成最新优选清单（全局 24h 冷却 + 15m 防误触保护）">${svg("refresh-cw", 15)}更新检测</button>
              </div>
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

          <section class="edge-checklist" aria-label="节点优选清单">
            <div id="edge-run-bar" class="edge-run-bar" hidden>
              <span class="edge-section-label">节点清单</span>
              <select id="edge-run-select" aria-label="选择上线或候选记录" onchange="selectEdgeRun(this.value)">
                <option value="">暂无记录</option>
              </select>
            </div>
            <div id="edge-run-diagnosis" class="edge-diag-wrap" hidden></div>
            <div id="edge-routes-list">
              <div class="edge-skeleton-list" aria-hidden="true">
                <div class="edge-skeleton-card"></div>
                <div class="edge-skeleton-card"></div>
                <div class="edge-skeleton-card"></div>
              </div>
            </div>
          </section>
        </div>
        <div id="edge-publish-bar" class="modal-actions edge-publish-bar" hidden>
          <p id="edge-publish-note" class="edge-publish-note" hidden></p>
          <button id="edge-publish-btn" type="button" class="btn btn-primary" onclick="publishSelectedEdgeRun()" disabled>确认发布到 main</button>
        </div>
      </div>
    </div>`;

export const edgeScript = String.raw`
    let edgeLoaded = false;
    let edgeStatus = null;
    let edgeStatusFetchedAt = 0;
    let edgeSelectedRunId = '';
    let edgeSelectedRun = null;
    let edgeRunCache = new Map();
    let edgeRenderedRunKey = '';
    let edgePollTimer = null;
    let edgeTickTimer = null;
    let edgePrefetchTimer = null;
    let edgeStatusRequest = 0;
    let edgeRunRequest = 0;
    let edgeActionBusy = false;
    let edgeLastJobId = '';
    let edgeLastJobStatus = '';
    let edgeDiagnosisPayload = '';

    const EDGE_STALE_MS = 15000;

    const edgeActionLabels = {
      probe: '更新检测',
      reuse: '更新配置',
      'sync-main': '更新主配置',
      publish: '发布到 main',
    };

    const edgeCategoryMeta = {
      network: { label: '网络波动', tone: 'warn' },
      config: { label: '规则或配置问题', tone: 'bad' },
      code: { label: '程序内部异常', tone: 'bad' },
    };

    function edgeSkeletonHtml() {
      return (
        '<div class="edge-skeleton-list" aria-hidden="true">' +
        '<div class="edge-skeleton-card"></div>' +
        '<div class="edge-skeleton-card"></div>' +
        '<div class="edge-skeleton-card"></div>' +
        '</div>'
      );
    }

    function isEdgeModalOpen() {
      return Boolean(byId('edge-modal')?.classList.contains('show'));
    }

    function scheduleEdgePrefetch() {
      if (!loggedIn || edgeLoaded || edgePrefetchTimer || !byId('edge-modal')) return;
      const run = () => {
        edgePrefetchTimer = null;
        if (!loggedIn || edgeLoaded || !byId('edge-modal')) return;
        loadEdgeStatus({ silent: true, prefetch: true });
      };
      if (typeof requestIdleCallback === 'function') {
        edgePrefetchTimer = requestIdleCallback(run, { timeout: 2200 });
      } else {
        edgePrefetchTimer = setTimeout(run, 800);
      }
    }

    function cancelEdgePrefetch() {
      if (!edgePrefetchTimer) return;
      if (typeof cancelIdleCallback === 'function') {
        try { cancelIdleCallback(edgePrefetchTimer); } catch {}
      }
      clearTimeout(edgePrefetchTimer);
      edgePrefetchTimer = null;
    }

    function openEdgeModal() {
      const modal = byId('edge-modal');
      if (!loggedIn || !modal) return;
      cancelEdgePrefetch();
      modal.classList.add('show');
      const stale = !edgeLoaded || Date.now() - edgeStatusFetchedAt > EDGE_STALE_MS;
      const running = edgeStatus?.job?.status === 'running';
      if (stale || running) {
        loadEdgeStatus({ silent: edgeLoaded });
      } else {
        updateEdgeButtons();
      }
    }

    function closeEdgeModal() {
      stopEdgeTimers();
      byId('edge-modal')?.classList.remove('show');
    }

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
        : run.wasPublished
          ? '上次上线'
          : !run.validationOk || run.planStatus === 'blocked'
            ? '已拦截'
            : run.previewOnly
              ? '仅预览'
              : run.planStatus === 'degraded'
                ? '降级可发'
                : '待审核';
      return edgeFormatWhen(run.createdAt) + ' · ' + state;
    }

    function setEdgePill(el, text, tone = '') {
      if (!el) return;
      const cls = 'edge-pill' + (tone ? ' tone-' + tone : '');
      if (el.textContent !== text) el.textContent = text;
      if (el.className !== cls) el.className = cls;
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
      const reuseBtn = byId('edge-reuse-btn');
      if (reuseBtn) reuseBtn.disabled = running;
      const probeBtn = byId('edge-probe-btn');
      if (probeBtn) {
        probeBtn.disabled = running || globalCdMs > 0 || bothBlocked;
        let nextHtml = icon('refresh-cw', 15) + '更新检测';
        let nextTitle = '在家里路由器直连测速并生成最新优选清单（全局 24h 冷却 + 15m 防误触保护）';
        if (globalCdMs > 0 && !running) {
          const mins = Math.max(1, Math.ceil(globalCdMs / 60000));
          nextHtml = icon('refresh-cw', 15) + '冷却中 · ' + mins + ' 分';
          nextTitle = '防风控防误触冷却中，还需等待约 ' + mins + ' 分钟；仅改规则请点「更新配置」';
        } else if (bothBlocked && !running) {
          const waitText =
            Number.isFinite(bothWaitMs) && bothWaitMs > 0
              ? edgeFormatHoursOrMins(bothWaitMs)
              : '冷却期';
          nextHtml = icon('refresh-cw', 15) + '冷却中 · ' + waitText;
          nextTitle = '全局 24 小时防风控冷却保护中（剩余约 ' + waitText + '）；仅改规则请点「更新配置」';
        }
        if (probeBtn.dataset.labelKey !== nextHtml) {
          probeBtn.dataset.labelKey = nextHtml;
          probeBtn.innerHTML = nextHtml;
        }
        if (probeBtn.title !== nextTitle) probeBtn.title = nextTitle;
      }
      const pub = byId('edge-publish-btn');
      if (pub) {
        const can = Boolean(edgeSelectedRun && edgeSelectedRun.canPublish && !running);
        pub.disabled = !can;
        const pubText =
          edgeStatus?.job?.status === 'running' && edgeStatus?.job?.action === 'publish'
            ? '正在发布验收…'
            : '确认发布到 main';
        if (pub.textContent !== pubText) pub.textContent = pubText;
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
        if (!el || !started || edgeStatus?.job?.status !== 'running' || !isEdgeModalOpen()) {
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
        if (loggedIn && isEdgeModalOpen()) {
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
        byId('edge-kpi-03-sub').textContent = 'AI 纯净线路';
        updateEdgeButtons();
        return;
      }

      const job = edgeStatus.job;
      const running = job?.status === 'running';
      if (running) {
        setEdgePill(connPill, (edgeActionLabels[job.action] || '任务') + '中', 'accent');
      } else {
        setEdgePill(connPill, '已连接', 'ok');
      }

      const lv = edgeStatus.lastVerified;
      const receipt = edgeStatus.latestReceipt;
      const metaParts = [];
      if (receipt?.acceptedAt) metaParts.push('最近发布 ' + edgeFormatWhen(receipt.acceptedAt));
      else if (lv?.verifiedAt) metaParts.push('最近验证 ' + edgeFormatWhen(lv.verifiedAt));
      else metaParts.push('尚未有线上发布记录');

      const guard = edgeStatus.probeGuard;
      if (guard) {
        const flowerCdMs = edgeCooldownRemainingMs('flowerCooldownRemainingMs');
        const immCdMs = edgeCooldownRemainingMs('immCooldownRemainingMs');
        if (flowerCdMs > 0 && immCdMs > 0) {
          metaParts.push('全局冷却剩余 ' + edgeFormatHoursOrMins(Math.min(flowerCdMs, immCdMs)));
        } else if (guard.immProbeEnabled === false) {
          metaParts.push('IMM 静默保护');
        } else if (immCdMs > 0) {
          metaParts.push('IMM 冷却剩余 ' + edgeFormatHoursOrMins(immCdMs));
        } else if (flowerCdMs > 0) {
          metaParts.push('Flower 冷却剩余 ' + edgeFormatHoursOrMins(flowerCdMs));
        } else {
          metaParts.push('全局防风控已开启');
        }
      }
      const nextMeta = metaParts.join(' · ');
      if (liveMeta.textContent !== nextMeta) liveMeta.textContent = nextMeta;

      const counts = lv?.counts;
      const k1 = counts ? counts.edge01 + ' 节点' : '—';
      const k2 = counts ? counts.edge02 + ' 节点' : '—';
      const k3 = counts ? counts.edge03 + ' 节点' : '—';
      const k3Sub = lv?.primaryCountry ? 'AI · 主选 ' + lv.primaryCountry : 'AI 纯净线路';
      if (byId('edge-kpi-01').textContent !== k1) byId('edge-kpi-01').textContent = k1;
      if (byId('edge-kpi-02').textContent !== k2) byId('edge-kpi-02').textContent = k2;
      if (byId('edge-kpi-03').textContent !== k3) byId('edge-kpi-03').textContent = k3;
      if (byId('edge-kpi-03-sub').textContent !== k3Sub) byId('edge-kpi-03-sub').textContent = k3Sub;

      if (running) {
        const label = edgeActionLabels[job.action] || '后台任务';
        const elapsed = job.startedAt
          ? edgeFormatDuration(Date.now() - Date.parse(job.startedAt))
          : '0 秒';
        const bannerKey = 'run:' + job.id;
        if (banner.dataset.bannerKey !== bannerKey) {
          banner.dataset.bannerKey = bannerKey;
          banner.hidden = false;
          banner.innerHTML =
            '<div class="edge-running">' +
            '<span class="edge-spin" aria-hidden="true">' + icon('loader-circle', 17) + '</span>' +
            '<div class="edge-running-copy">' +
            '<strong>正在路由器执行：' + esc(label) + '</strong>' +
            '<span>已耗时 <b id="edge-job-elapsed" class="mono">' + esc(elapsed) + '</b> · 可关闭弹窗，任务将在后台继续</span>' +
            '</div></div>';
        }
        startEdgeTick();
      } else if (job?.status === 'failed' && job.diagnosis) {
        const bannerKey = 'fail:' + job.id + ':' + (job.diagnosis.code || '');
        if (banner.dataset.bannerKey !== bannerKey) {
          banner.dataset.bannerKey = bannerKey;
          banner.hidden = false;
          banner.innerHTML = renderEdgeDiagnosisCard(job.diagnosis);
        }
      } else if (!banner.hidden) {
        banner.dataset.bannerKey = '';
        banner.hidden = true;
        banner.textContent = '';
      }

      updateEdgeButtons();
    }

    function edgeRunSignature(run) {
      if (!run) return '';
      return (
        run.runId +
        '|' +
        (run.isPublished ? '1' : '0') +
        '|' +
        (run.canPublish ? '1' : '0') +
        '|' +
        run.planStatus +
        '|' +
        (run.validationOk ? '1' : '0') +
        '|' +
        (run.edges || [])
          .map(
            (e) =>
              e.edge +
              ':' +
              e.effectiveNodes +
              ':' +
              (e.addedNodes?.length || 0) +
              ':' +
              (e.removedNodes?.length || 0) +
              ':' +
              (e.frozen ? 1 : 0) +
              ':' +
              (e.degraded ? 1 : 0)
          )
          .join(',')
      );
    }

    function renderEdgeRunDetail() {
      const runBar = byId('edge-run-bar');
      const diagWrap = byId('edge-run-diagnosis');
      const list = byId('edge-routes-list');
      const pubBar = byId('edge-publish-bar');
      const pubNote = byId('edge-publish-note');
      if (!list || !diagWrap || !pubBar) return;

      const runs = edgeStatus?.runs || [];
      if (runBar) runBar.hidden = !runs.length;

      const run = edgeSelectedRun;
      if (!run) {
        edgeRenderedRunKey = '';
        diagWrap.hidden = true;
        pubBar.hidden = true;
        list.innerHTML = edgeStatus
          ? runs.length
            ? edgeSkeletonHtml()
            : '<div class="empty"><strong>还没有优选记录</strong><p class="edge-empty-hint">点击「更新检测」即可在路由器上测速生成待审核清单。</p></div>'
          : '<div class="empty"><strong>无法连接路由器节点优选服务</strong><p class="edge-empty-hint">请确认 iStoreOS 上 edge-console 容器与 Cloudflare 隧道处于运行状态，然后重试。</p><button type="button" class="btn btn-outline" onclick="loadEdgeStatus({ force: true })">重新连接</button></div>';
        updateEdgeButtons();
        return;
      }

      const sig = edgeRunSignature(run);
      if (sig === edgeRenderedRunKey) {
        updateEdgeButtons();
        return;
      }
      edgeRenderedRunKey = sig;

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
            const hasDiff = !run.isPublished && (added.length > 0 || removed.length > 0);
            const changeBadge = edge.frozen
              ? '<span class="edge-pill tone-warn">冻结沿用</span>'
              : edge.degraded
                ? '<span class="edge-pill tone-warn">已降级</span>'
                : run.isPublished
                  ? '<span class="edge-pill tone-ok">已生效</span>'
                  : hasDiff
                    ? '<span class="edge-pill tone-accent">+' + added.length + ' / -' + removed.length + '</span>'
                    : '<span class="edge-pill">无变动</span>';

            const diffHtml = hasDiff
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
              '<details class="edge-route">' +
              '<summary class="edge-route-summary">' +
              '<div class="edge-route-top">' +
              '<div class="edge-route-id">' +
              '<span class="edge-num mono">' + (routeLabels[edge.edge] || '—') + '</span>' +
              '<div class="edge-route-copy">' +
              '<strong class="edge-route-name">' + esc(edge.title) + '</strong>' +
              '<span class="edge-route-sub">' + esc(edge.subtitle) + '</span>' +
              '</div></div>' +
              '<div class="edge-route-stat">' +
              '<span class="mono edge-node-total">' + edge.effectiveNodes + ' 节点</span>' +
              changeBadge +
              '<span class="edge-chevron" aria-hidden="true">' + icon('chevron-down', 15) + '</span>' +
              '</div></div>' +
              '<div class="edge-route-preview">' + esc(groupSummary || '点击展开查看节点明细') + '</div>' +
              '</summary>' +
              '<div class="edge-route-body">' +
              diffHtml +
              '<div class="edge-groups-body">' + (groupsBody || '<p class="edge-submeta">暂无节点</p>') + '</div>' +
              '</div></details>'
            );
          })
          .join('') +
        '</div>';

      if (run.canPublish) {
        const totalAdded = run.edges.reduce((n, e) => n + (e.addedNodes?.length || 0), 0);
        const totalRemoved = run.edges.reduce((n, e) => n + (e.removedNodes?.length || 0), 0);
        pubBar.hidden = false;
        if (pubNote) {
          pubNote.hidden = !(totalAdded || totalRemoved);
          pubNote.textContent = totalAdded || totalRemoved
            ? '本次变更：+' + totalAdded + ' 新增 / -' + totalRemoved + ' 移出'
            : '';
        }
      } else {
        pubBar.hidden = true;
        if (pubNote) {
          pubNote.hidden = true;
          pubNote.textContent = '';
        }
      }
      updateEdgeButtons();
    }

    async function selectEdgeRun(runId, options = {}) {
      if (!loggedIn || !runId) return;
      const sel = byId('edge-run-select');
      const cached = !options.force ? edgeRunCache.get(runId) : null;
      if (cached) {
        edgeSelectedRunId = runId;
        edgeSelectedRun = cached;
        if (sel) sel.value = runId;
        renderEdgeRunDetail();
        return;
      }
      const generation = sessionGeneration;
      const req = ++edgeRunRequest;
      const res = await api('/api/edge/runs/' + encodeURIComponent(runId));
      if (!loggedIn || generation !== sessionGeneration || req !== edgeRunRequest) return;
      if (!res?.ok || !res.run) {
        if (!options.silent) showToast(res?.error?.message || '读取记录详情失败', 'error');
        if (sel && edgeSelectedRunId) sel.value = edgeSelectedRunId;
        return;
      }
      edgeRunCache.set(runId, res.run);
      edgeSelectedRunId = runId;
      edgeSelectedRun = res.run;
      if (sel) sel.value = runId;
      renderEdgeRunDetail();
    }

    async function loadEdgeStatus(options = {}) {
      if (!loggedIn || !byId('edge-modal')) return;
      const generation = sessionGeneration;
      const req = ++edgeStatusRequest;
      const refreshBtn = byId('edge-refresh-btn');
      if (refreshBtn && !options.silent) refreshBtn.disabled = true;
      const res = await api('/api/edge/status');
      if (!loggedIn || generation !== sessionGeneration || req !== edgeStatusRequest) return;
      if (refreshBtn) refreshBtn.disabled = false;

      if (!res?.ok) {
        if (options.prefetch) return;
        edgeStatus = null;
        edgeSelectedRun = null;
        edgeSelectedRunId = '';
        stopEdgeTimers();
        const liveMeta = byId('edge-live-meta');
        if (liveMeta) liveMeta.textContent = res?.error?.message || '连接路由器服务失败';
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
        if (prevRunning && job.status === 'succeeded') {
          edgeRunCache.clear();
          if (!options.prefetch) showToast(job.message || '后台任务已完成', 'ok');
          if (job.action === 'publish') {
            providersLoaded = false;
            invalidateSecondaryViews();
          }
          if (job.runId) edgeSelectedRunId = job.runId;
        } else if (prevRunning && job.status === 'failed') {
          edgeRunCache.clear();
          if (!options.prefetch) showToast(job.message || '后台任务未通过校验', 'error');
          if (job.runId) edgeSelectedRunId = job.runId;
        }
      }

      if (options.force) edgeRunCache.clear();
      if (res.latestRun && res.latestRun.runId) {
        edgeRunCache.set(res.latestRun.runId, res.latestRun);
      }

      const runs = Array.isArray(res.runs) ? res.runs : [];
      const sel = byId('edge-run-select');
      if (sel) {
        const optsHtml = runs.length
          ? runs
              .map((r) => '<option value="' + esc(r.runId) + '">' + esc(edgeShortRunLabel(r)) + '</option>')
              .join('')
          : '<option value="">暂无记录</option>';
        if (sel.dataset.optsKey !== optsHtml) {
          sel.dataset.optsKey = optsHtml;
          sel.innerHTML = optsHtml;
        }
      }

      renderEdgeOverview();

      const nextRunId =
        edgeSelectedRunId && runs.some((r) => r.runId === edgeSelectedRunId)
          ? edgeSelectedRunId
          : runs[0]?.runId || '';
      if (nextRunId) {
        if (sel) sel.value = nextRunId;
        const cached = edgeRunCache.get(nextRunId);
        if (cached) {
          edgeSelectedRunId = nextRunId;
          edgeSelectedRun = cached;
          renderEdgeRunDetail();
        } else {
          await selectEdgeRun(nextRunId, { silent: options.prefetch });
        }
      } else {
        edgeSelectedRunId = '';
        edgeSelectedRun = null;
        renderEdgeRunDetail();
      }

      if (res.job?.status === 'running' && isEdgeModalOpen()) scheduleEdgePoll();
      else stopEdgeTimers();
    }

    async function triggerEdgeJob(action) {
      if (!loggedIn || edgeActionBusy) return;
      if (action !== 'probe' && action !== 'reuse') return;
      const label = edgeActionLabels[action] || action;
      const guard = edgeStatus?.probeGuard;
      if (action === 'probe') {
        const globalCdMs = edgeCooldownRemainingMs('globalCooldownRemainingMs');
        if (globalCdMs > 0) {
          showToast('防风控防误触冷却中，还需等待约 ' + edgeFormatHoursOrMins(globalCdMs) + '；仅改规则请点「更新配置」', 'error');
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
            showToast('全局 24 小时防风控冷却保护中（剩余约 ' + waitText + '）；仅改规则请点「更新配置」', 'error');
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
            'IMM 静默保护已开启（0 连接）：本次仅在路由器直连测速 Flower 节点，IMM 兜底分组自动沿用已验证或白名单节点。\n耗时约 1–2 分钟，生成清单后需你确认才发布；如只改了规则请直接点「更新配置」。';
        } else if (immCdMs > 0) {
          probeHint =
            'IMM 处于 ' + guard.immCooldownHours + ' 小时冷却期内（剩余约 ' + edgeFormatHoursOrMins(immCdMs) + '）：本次将自动跳过 IMM，仅测速 Flower 节点。\n如只改了规则请直接点「更新配置」。';
        } else if (flowerCdMs > 0) {
          probeHint =
            'Flower 处于 ' + guard.flowerCooldownHours + ' 小时冷却期内（剩余约 ' + edgeFormatHoursOrMins(flowerCdMs) + '）：本次将自动跳过 Flower，仅测速 IMM 节点。\n如只改了规则请直接点「更新配置」。';
        } else {
          probeHint =
            '将在家里路由器直连测速 Flower 与 IMM（全局 24h 冷却 + 15m 防误触 + ≥60m 缓存 + 节点随机间隔保护），耗时约 2–3 分钟。\n生成清单后需你确认才发布；如只改了规则请直接点「更新配置」。';
        }
        if (guard.lastProbeAt) {
          probeHint += '\n上次测速：' + edgeFormatWhen(guard.lastProbeAt);
        }
      }
      if (action === 'probe' && !await ask('开始更新检测', probeHint, '开始检测')) return;
      if (!loggedIn) return;
      const generation = sessionGeneration;
      edgeActionBusy = true;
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
        await loadEdgeStatus({ silent: true, force: true });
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
        '将本次优选结果发布到统一订阅中心 main 配置' +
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
            edgeRenderedRunKey = '';
            renderEdgeRunDetail();
          }
          return;
        }
        showToast('已提交发布任务，正在路由器执行并读回验收…', 'ok');
        await loadEdgeStatus({ silent: true, force: true });
      } finally {
        if (generation === sessionGeneration) {
          edgeActionBusy = false;
          updateEdgeButtons();
        }
      }
    }

    function resetEdge() {
      cancelEdgePrefetch();
      stopEdgeTimers();
      ++edgeStatusRequest;
      ++edgeRunRequest;
      edgeLoaded = false;
      edgeStatus = null;
      edgeStatusFetchedAt = 0;
      edgeSelectedRunId = '';
      edgeSelectedRun = null;
      edgeRunCache.clear();
      edgeRenderedRunKey = '';
      edgeActionBusy = false;
      edgeLastJobId = '';
      edgeLastJobStatus = '';
      edgeDiagnosisPayload = '';
      byId('edge-modal')?.classList.remove('show');
      const sel = byId('edge-run-select');
      if (sel) sel.dataset.optsKey = '';
      const list = byId('edge-routes-list');
      if (list) list.innerHTML = edgeSkeletonHtml();
      const banner = byId('edge-banner');
      if (banner) {
        banner.dataset.bannerKey = '';
        banner.hidden = true;
        banner.textContent = '';
      }
    }
`;

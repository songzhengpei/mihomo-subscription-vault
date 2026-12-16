import { svg } from "./icons.ts";
import { sheetHeading } from "./workspace.ts";

export const libraryHtml = `
    <div id="tab-llm" class="tab-content">
      <div class="card lib-list">
        <div id="llm-store-note" class="status-msg" role="alert"></div>
        <div id="llm-status" class="status-msg" role="status" aria-live="polite"></div>
        <div id="llm-keys-list"></div>
      </div>
      <footer><span id="llm-count" aria-live="polite"></span><button id="llm-refresh" onclick="loadLlmKeys()">${svg("refresh-cw", 14)}刷新列表</button></footer>
      <div id="llm-add-panel" class="modal-overlay">
        <form class="modal" role="dialog" aria-modal="true" aria-labelledby="llm-add-title" onsubmit="event.preventDefault(); submitLlmAdd(this)">
          ${sheetHeading("添加大模型密钥", "key", "llm-add-title")}
          <div class="sheet-body">
            <div class="form-group">
              <label for="llm-add-name">名称</label>
              <input id="llm-add-name" required maxlength="64" placeholder="例如 DeepSeek 工作账号" autocomplete="off">
            </div>
            <div class="form-group">
              <label for="llm-add-slug">固定标识</label>
              <input id="llm-add-slug" required maxlength="63" autocapitalize="none" spellcheck="false" autocomplete="off" placeholder="deepseek-work" pattern="[a-z0-9]([a-z0-9\\-]*[a-z0-9])?" aria-describedby="llm-slug-help">
              <p class="lib-hint" id="llm-slug-help">使用小写字母、数字或中间的短横线。保存后不可修改。</p>
            </div>
            <div class="form-group">
              <label for="llm-add-key">API 密钥</label>
              <input id="llm-add-key" required type="password" minlength="8" maxlength="512" autocomplete="new-password" placeholder="粘贴完整密钥">
            </div>
            <div id="llm-add-status" class="status-msg" role="status" aria-live="polite"></div>
          </div>
          <div class="modal-actions">
            <button class="btn btn-outline" type="button" onclick="closeLlmAdd()">取消</button>
            <button class="btn btn-primary" type="submit">保存并添加</button>
          </div>
        </form>
      </div>
    </div>

    <div id="tab-history" class="tab-content">
      <div class="card lib-list">
        <div class="lib-toolbar">
          <div class="lib-filters">
            <select id="history-slug" aria-label="按订阅筛选" onchange="loadHistory()"><option value="">全部订阅</option></select>
            <select id="history-type" aria-label="按版本状态筛选" onchange="renderHistory(cachedHistoryEntries, historyFilterSlug)">
              <option value="all">全部版本</option>
              <option value="current">当前版本</option>
              <option value="past">历史版本</option>
            </select>
          </div>
          <button class="btn btn-outline btn-icon" aria-label="刷新历史版本" title="刷新历史版本" onclick="loadHistory()">${svg("refresh-cw", 17)}</button>
        </div>
        <div id="history-status" class="status-msg" role="status"></div>
        <div id="history-list"></div>
      </div>
      <p class="lib-note"><span>回滚会切换固定链接指向的版本。只想保存副本，请选择「下载配置」。</span></p>
    </div>

    <div id="tab-backup" class="tab-content">
      <div class="backup-grid">
        <div class="card backup-col">
          <div class="lib-heading">
            <span class="tile">${svg("archive", 22)}</span>
            <div><h2 class="card-title">本地备份</h2><p class="lib-hint">通过 ZIP 与 SlClash 互导订阅</p></div>
          </div>
          <section class="lib-sync">
            <h3>从云端导出</h3>
            <p class="lib-hint">下载全部订阅及版本依赖，保存在这台设备上。</p>
            <div class="backup-actions"><button class="btn btn-primary" onclick="doUnifiedExport()">${svg("download", 17)}下载订阅 ZIP</button></div>
            <div id="unified-export-status" class="status-msg" role="status" aria-live="polite"></div>
          </section>
          <section class="lib-sync">
            <h3>从本地导入</h3>
            <p class="lib-hint">校验 ZIP 后写入云端，生成可回滚的新版本。</p>
            <div class="lib-drop">
              <input id="import-file" class="file-input-hidden" type="file" accept=".zip,application/zip">
              <label id="import-drop" class="file-drop" for="import-file">
                ${svg("upload", 21)}
                <span id="import-file-name">选择 ZIP 文件</span>
                <small><span class="drop-hint">或拖放到这里，</span>最大 20 MiB</small>
              </label>
            </div>
            <div class="backup-actions"><button id="import-button" class="btn btn-primary" onclick="doUnifiedImport()" disabled>验证并导入</button></div>
            <div id="import-status" class="status-msg" role="status" aria-live="polite"></div>
          </section>
        </div>
        <div class="card backup-col">
          <div class="lib-heading">
            <span class="tile tone-2">${svg("cloud", 23)}</span>
            <div><h2 class="card-title">WebDAV 同步</h2><p class="lib-hint">连接自己的远程存储</p></div>
          </div>
          <div class="lib-sync">
            <div class="form-grid webdav-fields">
              <div class="form-group full">
                <label for="webdav-url">WebDAV 地址</label>
                <input id="webdav-url" type="url" autocapitalize="none" spellcheck="false" placeholder="https://dav.example.com/dav/">
              </div>
              <div class="form-group full">
                <label for="webdav-remote-path">远程路径</label>
                <input id="webdav-remote-path" autocapitalize="none" spellcheck="false" placeholder="/mihomo-vault/通用-backup-v1.zip" value="/clash-verge-rev-backup/worker-backup.zip">
              </div>
              <div class="form-group">
                <label for="webdav-username">用户名</label>
                <input id="webdav-username" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="账号或邮箱">
              </div>
              <div class="form-group">
                <label for="webdav-password">密码</label>
                <input id="webdav-password" type="password" autocomplete="new-password" placeholder="应用专用密码">
              </div>
            </div>
            <p class="lib-hint">测试、推送和恢复使用已保存的配置。修改后请先保存。</p>
            <div class="webdav-actions">
              <button class="btn btn-primary" onclick="saveWebDAVConfig()">保存配置</button>
              <button class="btn btn-outline" onclick="testWebDAV()">测试连接</button>
            </div>
            <div id="webdav-config-status" class="status-msg" role="status" aria-live="polite"></div>
          </div>
          <section class="lib-sync">
            <h3>远程备份</h3>
            <p class="lib-hint">推送当前订阅 ZIP，或从远程文件列表选择一份备份恢复。</p>
            <div class="webdav-actions">
              <button class="btn btn-outline" onclick="pushWebDAV()">${svg("upload", 16)}推送备份</button>
              <button class="btn btn-outline" onclick="pullWebDAV()">${svg("download", 16)}选择备份恢复</button>
            </div>
          </section>
          <div id="webdav-status" class="status-msg" role="status" aria-live="polite"></div>
        </div>
      </div>
      <div id="backup-picker-modal" class="modal-overlay">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="backup-picker-title">
          ${sheetHeading("选择要恢复的备份", "archive", "backup-picker-title")}
          <div class="sheet-body"><div id="backup-picker-list"></div></div>
        </div>
      </div>
    </div>
`;

export const libraryScript = String.raw`
    function openLlmAdd() {
      const panel = document.getElementById('llm-add-panel');
      const status = document.getElementById('llm-add-status');
      status.className = 'status-msg';
      status.textContent = '';
      panel.classList.add('show');
    }

    function closeLlmAdd() {
      const panel = document.getElementById('llm-add-panel');
      panel.querySelector('form').reset();
      panel.classList.remove('show');
    }

    async function submitLlmAdd(form) {
      const button = form.querySelector('[type="submit"]');
      if (button.disabled) return;
      button.disabled = true;
      try { await saveLlmKey(); }
      finally { button.disabled = false; }
    }

    function closeBackupPicker() {
      const panel = document.getElementById('backup-picker-modal');
      panel.classList.remove('show');
      document.getElementById('backup-picker-list').replaceChildren();
    }

    function showBackupPicker(files) {
      const list = document.getElementById('backup-picker-list');
      list.replaceChildren();
      for (const f of files) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'lib-picker';
        const source = f.name.includes('android') ? 'SlClash' : f.name.includes('windows') ? 'Clash Verge' : 'Worker';
        const details = [source, (f.size / 1024).toFixed(1) + ' KB', f.lastModified].filter(Boolean).join(' · ');
        button.innerHTML = icon('archive',18) + '<span><strong>' + esc(f.name) + '</strong><small>' + esc(details) + '</small></span>' + icon('chevron-right',17);
        button.addEventListener('click', () => { closeBackupPicker(); doPullWebDAV(f.name); });
        list.appendChild(button);
      }
      const status = document.getElementById('webdav-status');
      status.className = 'status-msg';
      status.textContent = '';
      document.getElementById('backup-picker-modal').classList.add('show');
    }

    function libraryDate(value) {
      const date = new Date(value);
      if (!value || !Number.isFinite(date.getTime())) return '—';
      const two = n => String(n).padStart(2, '0');
      return date.getFullYear() + '-' + two(date.getMonth()+1) + '-' + two(date.getDate()) +
        '<small>' + two(date.getHours()) + ':' + two(date.getMinutes()) + ':' + two(date.getSeconds()) + '</small>';
    }

    function renderVersionDetails(entry) {
      const v = entry.version;
      const date = new Date(v.createdAt);
      const fields = [
        ['订阅标识', entry.slug, true],
        ['发布时间', v.createdAt && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '—'],
        ['来源', v.sourceHost === 'manual' ? '手动上传' : v.sourceHost],
        ['节点数', v.nodeCount],
        ['节点文件', Number.isFinite(v.contentLength) ? (v.contentLength / 1024).toFixed(1) + ' KiB' : '—'],
        ['版本标识', v.versionId, true],
        ['摘要前缀', v.sha256Prefix ? 'SHA-256 · ' + v.sha256Prefix : '—', true]
      ];
      return '<div class="lib-detail-name"><strong>' + esc(entry.name || entry.slug) + '</strong>' +
        (v.isCurrent ? '<span class="lib-current">当前版本</span>' : '<small>历史版本</small>') + '</div>' +
        '<dl class="lib-detail-list">' + fields.map(([label, value, mono]) =>
          '<dt>' + label + '</dt><dd' + (mono ? ' class="mono"' : '') + '>' + esc(value ?? '—') + '</dd>'
        ).join('') + '</dl><details class="lib-detail-raw"><summary>查看原始 JSON</summary><pre>' +
        esc(JSON.stringify(v, null, 2)) + '</pre></details>';
    }

    function deleteButton(label, subject) {
      return '<button class="row-icon row-danger" data-lib-action="delete" title="' + label +
        '" aria-label="' + esc(label + ' ' + subject) + '">' + icon('trash-2',17) + '</button>';
    }

    function renderHistory(entries, slug) {
      const el = document.getElementById('history-list');
      const type = document.getElementById('history-type').value;
      const list = entries.filter(e => (!slug || e.slug === slug) &&
        (type === 'all' || (type === 'current') === !!e.version.isCurrent));
      if (!list.length) {
        el.innerHTML = '<div class="empty">' + (entries.length ? '当前筛选条件下没有版本' : '暂无版本，订阅更新成功后会显示在这里。') + '</div>';
        return;
      }
      list.sort((a,b) => new Date(b.version.createdAt) - new Date(a.version.createdAt));
      let html = '<div class="lib-row lib-version lib-head" aria-hidden="true"><span>订阅与来源</span><span>发布时间</span><span>节点与大小</span><span>操作</span></div>';
      for (const e of list) {
        const v = e.version;
        const subject = (e.name || e.slug) + ' ' + v.versionId;
        html += '<div class="lib-row lib-version" data-history-slug="' + esc(e.slug) + '" data-history-version="' + esc(v.versionId) + '">';
        html += '<div><strong>' + esc(e.name || e.slug) + (v.isCurrent ? '<span class="lib-current">当前</span>' : '') + '</strong>';
        html += '<small>' + esc(e.slug) + (v.sourceHost ? ' · ' + esc(v.sourceHost === 'manual' ? '手动上传' : v.sourceHost) : '') + '</small></div>';
        html += '<div class="lib-date">' + libraryDate(v.createdAt) + '</div>';
        html += '<div class="lib-size">' + esc(v.nodeCount ?? '—') + ' 个节点<small>' + (v.contentLength / 1024).toFixed(1) + ' KB</small></div>';
        html += '<div class="row-tools' + (v.isCurrent ? ' row-pair' : '') + '">';
        html += '<button class="row-main" title="下载完整配置" data-lib-action="download">下载配置</button>';
        html += '<button data-lib-action="details" aria-label="版本详情 ' + esc(subject) + '">详情</button>';
        if (!v.isCurrent) {
          html += '<button data-lib-action="rollback">回滚</button>';
          html += deleteButton('删除版本',subject);
        }
        html += '</div></div>';
      }
      el.innerHTML = html;
    }

    document.getElementById('history-list').addEventListener('click', event => {
      const button = event.target.closest('button[data-lib-action]');
      if (!button) return;
      const row = button.closest('[data-history-slug]');
      const slug = row.dataset.historySlug, version = row.dataset.historyVersion;
      switch (button.dataset.libAction) {
        case 'download': return downloadVersion(slug,version);
        case 'details': return showMeta(slug,version);
        case 'rollback': return doRollback(slug,version);
        case 'delete': return deleteVersion(slug,version);
      }
    });

    document.getElementById('llm-keys-list').addEventListener('click', event => {
      const button = event.target.closest('button[data-lib-action]');
      if (!button || button.disabled) return;
      const slug = button.closest('[data-llm-slug]').dataset.llmSlug;
      switch (button.dataset.libAction) {
        case 'copy': return copyLlmDirect(slug, button);
        case 'view': return openLlmView(slug);
        case 'edit': return openLlmModal(slug);
        case 'delete': return removeLlmKey(slug);
      }
    });

    function renderLlmKeys(keys) {
      const el = document.getElementById('llm-keys-list');
      document.getElementById('llm-count').textContent = '共 ' + keys.length + ' 个密钥';
      if (!keys.length) {
        el.innerHTML = '<div class="empty"><span class="tile">' + icon('key', 22) + '</span><strong>还没有密钥</strong>点击「添加密钥」保存第一条。</div>';
        return;
      }
      let html = '<div class="lib-row lib-key lib-head" aria-hidden="true"><span>名称与标识</span><span>密钥</span><span>更新时间</span><span>操作</span></div>';
      for (const item of keys) {
        html += '<div class="lib-row lib-key" data-llm-slug="' + esc(item.slug) + '">';
        html += '<div class="lib-name"><span class="tile">' + icon('key', 20) + '</span><div><strong>' + esc(item.name || item.slug) + '</strong><small class="mono">' + esc(item.slug) + '</small></div></div>';
        html += '<span class="mono lib-mask">' + maskedLlmHint(item) + '</span>';
        html += '<div class="lib-date">' + libraryDate(item.updatedAt) + '</div>';
        const disabled = item.secretPresent ? '' : ' disabled';
        html += '<div class="row-tools"><button class="row-main" data-lib-action="copy"' + disabled + '>' + icon('copy', 15) + '复制密钥</button>';
        html += '<button data-lib-action="view"' + disabled + '>查看</button>';
        html += '<button data-lib-action="edit">编辑</button>';
        html += deleteButton('删除密钥',item.name || item.slug);
        html += '</div></div>';
      }
      el.innerHTML = html;
    }
`;

import { appName, brand, favicon } from "./identity.ts";
import { iconSprite, svg } from "./icons.ts";
import { sortingScript } from "./sorting.ts";
import { landscape } from "./landscape.ts";
import { styles } from "./styles.ts";
import {
  masthead,
  heading,
  subscriptions,
  utilityDialogs,
} from "./workspace.ts";
import { workspaceScript } from "./workspace-client.ts";
import { libraryHtml, libraryScript } from "./library.ts";
import { activityHtml, activityScript } from "./activity.ts";

export function getAdminHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
  <title>${appName}</title>
  ${favicon}
  <style>${styles}</style>
</head>
<body>
  ${iconSprite}
  <div id="auth-screen">
    ${landscape}
    <div class="auth-box">
      <h1>${brand}</h1>
      <h2 id="auth-title">账号登录</h2>
      <form id="auth-form" aria-labelledby="auth-title" onsubmit="doAuth(event)">
        <div class="auth-field">
          <label class="sr" for="username-input">用户名</label>
          <input type="text" id="username-input" name="username" placeholder="请输入用户名" autocomplete="username" autofocus required>
        </div>
        <div class="auth-field">
          <label class="sr" for="password-input">密码</label>
          <div class="password-wrap">
            <input type="password" id="password-input" name="password" placeholder="请输入密码" autocomplete="current-password" required>
            <button type="button" class="password-toggle" id="password-toggle" onclick="togglePassword()" aria-label="显示密码">显示</button>
          </div>
        </div>
        <div id="auth-error" class="auth-error" role="alert" aria-live="polite"></div>
        <button id="login-button" type="submit" class="btn btn-primary">登录</button>
      </form>
    </div>
  </div>


  <div id="main-screen" style="display:none">
    ${masthead}
    <main class="workspace"><div class="page">
      ${heading}
      <div id="tab-list" class="tab-content active">
        ${subscriptions}
        <div id="add-subscription-section" class="modal-overlay">
          <form id="add-form" class="modal" onsubmit="event.preventDefault();doUpdate()">
            <div class="sheet-heading"><h3>添加订阅</h3><button type="button" class="icon-btn" aria-label="关闭" onclick="closeAdd()">${svg("x")}</button></div>
            <div class="sheet-body">
              <div class="form-grid">
                <div class="form-group">
                  <label for="update-name">订阅名称</label>
                  <input id="update-name" placeholder="主订阅">
                </div>
                <div class="form-group">
                  <label for="update-slug">固定标识</label>
                  <input id="update-slug" autocapitalize="none" spellcheck="false" maxlength="63" placeholder="例如 main" autocomplete="off">
                </div>
                <div class="form-group">
                  <label for="update-mode">获取方式</label>
                  <select id="update-mode" onchange="changeSourceMode('update')">
                    <option value="auto">自动（直连遇到 403 时回退）</option>
                    <option value="direct">仅直连</option>
                    <option value="browser">仅浏览器</option>
                    <option value="relay">仅私有中继</option>
                    <option value="upload">上传订阅文件</option>
                  </select>
                </div>
                <div class="form-group" id="update-upload" style="display:none;grid-column:1 / -1">
                  <label for="update-file">Mihomo 配置或节点文件</label>
                  <input type="file" id="update-file" accept=".yaml,.yml,.txt,text/plain,application/yaml">
                  <p class="sync-hint">上传后沿用固定链接，保留已有上游地址。下次可再次上传，或改用在线获取。文件不含上游响应头，流量与到期信息可能缺失。ZIP 请到备份页导入。</p>
                </div>
                <div class="form-group" data-online="update">
                  <label for="update-url">订阅地址</label>
                  <input id="update-url" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://…" autocomplete="off">
                </div>
                <div class="form-group" data-online="update">
                  <label for="update-user-agent-select">客户端标识</label>
                  <select id="update-user-agent-select" onchange="changeUserAgentMode('update')">
                    <option value="clash-verge/v2.4.5">clash-verge/v2.4.5</option>
                    <option value="clash.meta/1.19.20">clash.meta/1.19.20</option>
                    <option value="SlClash clash-verge Platform/android">SlClash clash-verge Platform/android</option>
                    <option value="__custom__">自定义</option>
                  </select>
                  <input id="update-user-agent-custom" maxlength="256" placeholder="输入自定义客户端标识" style="display:none;margin-top:8px">
                </div>
              </div>
              <p class="sync-hint">固定标识用在订阅链接中。限 63 个字符，可用小写字母、数字和短横线，首尾不能是短横线。保存后不能修改。</p>
              <div class="modal-actions"><button type="button" class="btn btn-outline" onclick="closeAdd()">取消</button>
              <button id="update-save" type="submit" class="btn btn-primary">测试并添加</button></div>
              <div id="update-status" class="status-msg" role="status"></div>
            </div>
          </form>
        </div>
      </div>
      ${libraryHtml}
      ${activityHtml}
    </div></main>
  </div>
  ${utilityDialogs}
  <!-- Edit subscription modal -->
  <div id="edit-modal" class="modal-overlay">
    <div class="modal">
      <h3>编辑订阅</h3>
      <div class="form-group">
        <label for="edit-name">订阅名称</label>
        <input id="edit-name">
      </div>
      <div class="form-group">
        <label for="edit-mode">获取方式</label>
        <select id="edit-mode" onchange="changeSourceMode('edit')">
          <option value="auto">自动（直连遇到 403 时回退）</option>
          <option value="direct">仅直连</option>
          <option value="browser">仅浏览器</option>
          <option value="relay">仅私有中继</option>
          <option value="upload">上传订阅文件</option>
        </select>
      </div>
      <div class="form-group" id="edit-upload" style="display:none;grid-column:1 / -1">
        <label for="edit-file">Mihomo 配置或节点文件</label>
        <input type="file" id="edit-file" accept=".yaml,.yml,.txt,text/plain,application/yaml">
        <p class="sync-hint">上传后沿用固定链接，保留已有上游地址。下次可再次上传，或改用在线获取。文件不含上游响应头，流量与到期信息可能缺失。ZIP 请到备份页导入。</p>
      </div>
      <div class="form-group" data-online="edit">
        <label for="edit-url">订阅地址</label>
        <input id="edit-url" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://…" autocomplete="off">
      </div>
      <div class="form-group" data-online="edit">
        <label for="edit-user-agent-select">客户端标识</label>
        <select id="edit-user-agent-select" onchange="changeUserAgentMode('edit')">
          <option value="clash-verge/v2.4.5">clash-verge/v2.4.5</option>
          <option value="clash.meta/1.19.20">clash.meta/1.19.20</option>
          <option value="SlClash clash-verge Platform/android">SlClash clash-verge Platform/android</option>
          <option value="__custom__">自定义</option>
        </select>
        <input id="edit-user-agent-custom" maxlength="256" placeholder="输入自定义客户端标识" style="display:none;margin-top:8px">
      </div>
      <div class="modal-actions">
        <button class="btn btn-outline btn-sm" onclick="closeEditModal()">取消</button>
        <button class="btn btn-primary btn-sm" id="edit-save" onclick="saveEdit()">保存并更新</button>
      </div>
      <div id="edit-status" class="status-msg" role="status"></div>
    </div>
  </div>

  <!-- Metadata modal -->
  <div id="meta-modal" class="modal-overlay">
    <div class="modal">
      <h3>版本元数据</h3>
      <div id="meta-content"></div>
      <div class="close-btn">
        <button class="btn btn-outline btn-sm" onclick="closeModal()">关闭</button>
      </div>
    </div>
  </div>

  <!-- LLM credential viewer — plaintext is shown on open: the row action that
       opens it is already the explicit reveal step. -->
  <div id="llm-view-modal" class="modal-overlay">
    <div class="modal modal-sm">
      <h3 id="llm-view-title" class="modal-title"></h3>
      <div class="modal-subtitle">API 密钥</div>
      <span id="llm-view-secret" class="secret-value"></span>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px;flex-wrap:wrap">
        <button class="btn btn-primary btn-sm" id="llm-copy" disabled onclick="copyLlmPlain()">复制</button>
        <button class="btn btn-outline btn-sm" onclick="closeLlmView()">关闭</button>
      </div>
      <div id="llm-view-status" class="status-msg" role="status" aria-live="polite"></div>
    </div>
  </div>

  <!-- LLM credential modal -->
  <div id="llm-modal" class="modal-overlay">
    <div class="modal">
      <h3>编辑大模型密钥</h3>
      <div class="form-group">
        <label for="llm-name">名称</label>
        <input id="llm-name" maxlength="64">
      </div>
      <div class="form-group">
        <label for="llm-slug">固定标识</label>
        <input id="llm-slug" disabled>
      </div>
      <div class="form-group">
        <label for="llm-api-key">API 密钥</label>
        <input id="llm-api-key" type="password" autocomplete="off" placeholder="留空表示不修改">
      </div>
      <div class="modal-actions">
        <button class="btn btn-outline btn-sm" onclick="closeLlmModal()">取消</button>
        <button class="btn btn-primary btn-sm" id="llm-edit-save" onclick="saveLlmEdit()">保存并更新</button>
      </div>
      <div id="llm-modal-status" class="status-msg" role="status"></div>
    </div>
  </div>


  <script>
    ${workspaceScript}
    ${activityScript}
    function showMainScreen() {
      loggedIn=true;
      document.getElementById('auth-screen').style.display = 'none';
      document.getElementById('main-screen').style.display = 'block';
    }

    function showAuthScreen() {
      loggedIn=false;sessionGeneration++;pending.clear();
      sessionRequests.abort();
      sessionRequests=new AbortController();
      cancelProviderDrag();
      savingOrder=false;
      copyingLlm=false;
      closeMenu();resetActivity();
      if(byId('confirm-dialog').open) byId('confirm-dialog').close();
      document.querySelectorAll('.modal-overlay.show').forEach(dismissModal);
      providersLoaded=historyLoaded=webdavLoaded=llmLoaded=false;
      cachedProviders=[];llmKeys=[];cachedHistoryEntries=[];
      for(const id of ['providers-list','history-list','llm-keys-list','toast','meta-content','llm-status','webdav-status','import-status','history-slug'])byId(id).textContent='';
      for(const id of ['webdav-password','webdav-url','webdav-username','webdav-remote-path','llm-add-key','edit-url','find-value','import-file'])byId(id).value='';
      byId('history-type').value='all';
      pendingImportFile=null;
      syncImportPick();
      historyRequest++;
      byId('find-results').replaceChildren();
      byId('match-count').textContent='';
      backToRow=null;
      document.querySelectorAll('.status-msg').forEach(el=>{el.className='status-msg';el.textContent=''});
      byId('password-input').type='password';
      byId('password-toggle').textContent='显示';
      byId('password-toggle').setAttribute('aria-label','显示密码');
      document.title='登录 · ${appName}';
      document.getElementById('main-screen').style.display = 'none';
      document.getElementById('auth-screen').style.display = 'grid';
      document.getElementById('password-input').value = '';
      document.getElementById('username-input').focus();
    }

    function togglePassword() {
      const input = document.getElementById('password-input');
      const button = document.getElementById('password-toggle');
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      button.textContent = showing ? '显示' : '隐藏';
      button.setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
      input.focus();
    }

    async function doAuth(event) {
      event.preventDefault();
      const username = document.getElementById('username-input').value.trim();
      const passwordInput = document.getElementById('password-input');
      const password = passwordInput.value;
      const error = document.getElementById('auth-error');
      const button = document.getElementById('login-button');
      if (!username || !password) {
        error.textContent = '请输入用户名和密码';
        return;
      }
      error.textContent = '';
      button.disabled = true;
      button.textContent = '正在登录…';
      try {
        const response = await fetch('/api/auth/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result?.ok) {
          error.textContent = result?.error?.message || '登录失败，请稍后重试';
          passwordInput.select();
          return;
        }
        passwordInput.value = '';
        showMainScreen();
        openInitialPage();
      } catch {
        error.textContent = '无法连接到服务，请检查网络后重试';
      } finally {
        button.disabled = false;
        button.textContent = '登录';
      }
    }

    // Placeholders so a panel never looks broken while its data is in flight.
    function showLoadingPlaceholders() {
      const panels = [
        ['providers-list', providersLoaded],
        ['llm-keys-list', llmLoaded],
        ['history-list', historyLoaded],
      ];
      for (let index = 0; index < panels.length; index++) {
        const el = document.getElementById(panels[index][0]);
        if (el && !panels[index][1] && el.innerHTML === '') {
          el.innerHTML = '<div class="empty">加载中...</div>';
        }
      }
    }

    // Load sensitive secondary panels only when the user visits them.
    function openInitialPage() {
      const name=location.hash.slice(1);
      goTab(Object.hasOwn(pages,name)?name:'list',false);
    }

    async function checkSession() {
      // Verify the session before revealing the shell: rendering it first made
      // an unauthenticated visit flash the admin layout before bouncing to the
      // login form. The remaining panels load on first visit.
      try {
        const response = await fetch('/api/auth/session', {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        const result = await response.json();
        if (response.ok && result?.data?.authenticated) {
          showMainScreen();
          showLoadingPlaceholders();
          openInitialPage();
          return;
        }
      } catch { /* Show the login form below. */ }
      showAuthScreen();
    }

    async function doLogout() {
      const button=byId('user-actions');
      if(button.disabled)return;
      button.disabled=true;
      let signedOut=false;
      try {
        const response=await fetch('/api/auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
        });
        signedOut=response.ok;
      } catch {
        // Even when offline, erase all in-page secrets.
      } finally {
        button.disabled=false;
        showAuthScreen();
        byId('auth-error').textContent=signedOut?'':'页面已锁定，未能确认服务器退出。请关闭浏览器或联网后重新退出。';
      }
    }

    let sessionRequests=new AbortController();
    async function api(path, opts = {}) {
      try {
        const resp=await authenticatedFetch(path,{
          ...opts, headers:{'Content-Type':'application/json', ...opts.headers}
        });
        const result=await resp.json();
        if(!resp.ok && !result?.error) throw new Error();
        return result;
      } catch {
        return {ok:false,error:{message:'请求未完成，请检查网络并刷新确认结果。'}};
      }
    }

    async function authenticatedFetch(path, opts = {}) {
      const signal=sessionRequests.signal;
      const response = await fetch(path, {
        ...opts, signal,
        credentials: 'same-origin',
      });
      signal.throwIfAborted();
      if (response.status === 401) {
        showAuthScreen();
        throw new Error('登录状态已失效，请重新登录');
      }
      return response;
    }

    function showStatus(el, ok, msg) {
      el.textContent = msg;
      el.className = 'status-msg show ' + (ok ? 'success' : 'error');
      if(el.closest('.modal-overlay.show'))el.scrollIntoView({block:'nearest'});
    }

    // --- Provider list ---

    let cachedProviders = [];
    let providersLoaded = false;
    let providersRequest = 0;
    let historyLoaded = false;
    let webdavLoaded = false;

    function invalidateSecondaryViews() {
      historyLoaded = false;
    }

    ${sortingScript}

    // Apply an update/add result to the list immediately. The follow-up
    // loadProviders() only reconciles ordering in the background, so the row no
    // longer waits on a second round trip after the upstream fetch finishes.
    function upsertProviderLocal(entry) {
      let found = false;
      const next = cachedProviders.map((item) => {
        if (item.slug !== entry.slug) return item;
        found = true;
        return Object.assign({}, item, entry);
      });
      if (!found) next.push(entry);
      renderProviders(next);
    }

    function populateSlugDropdowns(providers) {
      cachedProviders = providers;
      for (const selectId of ['history-slug']) {
        const sel = document.getElementById(selectId);
        const current = sel.value;
        sel.innerHTML = '<option value="">全部订阅</option>';
        for (const p of providers) {
          const opt = document.createElement('option');
          opt.value = p.slug;
          opt.textContent = p.name || p.slug;
          sel.appendChild(opt);
        }
        // Restore previous selection if still valid
        if (current && providers.some(p => p.slug === current)) {
          sel.value = current;
        }
      }
    }

    async function loadProviders(options = {}) {
      const el = document.getElementById('providers-list');
      if (!options.silent && cachedProviders.length === 0) {
        el.innerHTML = '<div class="empty">加载中...</div>';
      }
      const generation=sessionGeneration;
      const request=++providersRequest;
      const res = await api('/api/providers');
      if(generation!==sessionGeneration || !loggedIn || request!==providersRequest)return;
      if (!res.ok) {
        const message=res.error?.message || '无法读取订阅，请检查网络后刷新。';
        if(cachedProviders.length){showToast(message);return;}
        providersLoaded=false;
        el.innerHTML = '<div class="empty">' + esc(message) + '</div>';
        return;
      }
      providersLoaded = true;
      renderProviders(res.data || []);
    }

    // --- Edit subscription ---

    let editingSlug = '';
    const USER_AGENT_OPTIONS = [
      'clash-verge/v2.4.5',
      'clash.meta/1.19.20',
      'SlClash clash-verge Platform/android',
    ];

    function setUserAgentValue(prefix, value) {
      const resolved = value || USER_AGENT_OPTIONS[0];
      const select = document.getElementById(prefix + '-user-agent-select');
      const custom = document.getElementById(prefix + '-user-agent-custom');
      if (USER_AGENT_OPTIONS.includes(resolved)) {
        select.value = resolved;
        custom.value = '';
      } else {
        select.value = '__custom__';
        custom.value = resolved;
      }
      changeUserAgentMode(prefix);
    }

    function changeUserAgentMode(prefix) {
      const select = document.getElementById(prefix + '-user-agent-select');
      const custom = document.getElementById(prefix + '-user-agent-custom');
      custom.style.display = select.value === '__custom__' ? 'block' : 'none';
    }

    function getUserAgentValue(prefix) {
      const select = document.getElementById(prefix + '-user-agent-select');
      if (select.value !== '__custom__') return select.value;
      return document.getElementById(prefix + '-user-agent-custom').value.trim();
    }

    function changeSourceMode(prefix) {
      const upload = document.getElementById(prefix + '-mode').value === 'upload';
      document.getElementById(prefix + '-upload').style.display = upload ? '' : 'none';
      document.querySelectorAll('[data-online="' + prefix + '"]').forEach(group => {
        group.style.display = upload ? 'none' : '';
      });
      if (!upload) document.getElementById(prefix + '-file').value = '';
    }

    async function publishSubscription(prefix, slug, name, url, userAgent, fetchMode) {
      const base = '/api/providers/' + encodeURIComponent(slug);
      try {
        if (fetchMode === 'upload') {
          const input = document.getElementById(prefix + '-file');
          const file = input.files[0];
          if (!file || !file.size) return { ok: false, error: { message: '请选择非空的订阅文件' } };
          const result = await api(base + '/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream', 'X-Vault-Name': encodeURIComponent(name) },
            body: file,
          });
          if (result.ok && input.files[0]===file) input.value = '';
          return result;
        }
        return await api(base + '/update', {
          method: 'POST',
          body: JSON.stringify({ name, sourceUrl: url, userAgent, fetchMode }),
        });
      } catch (e) {
        return { ok: false, error: { message: e.message || '未收到响应，请检查历史版本后重试' } };
      }
    }

    function openEditModal(slug) {
      const provider = cachedProviders.find(p => p.slug === slug) || {};
      editingSlug = slug;
      document.getElementById('edit-name').value = provider.name || slug;
      document.getElementById('edit-url').value = provider.sourceUrl || '';
      setUserAgentValue('edit', provider.userAgent);
      document.getElementById('edit-mode').value = provider.sourceUrl ? (provider.fetchMode || 'auto') : 'upload';
      document.getElementById('edit-file').value = '';
      changeSourceMode('edit');
      document.getElementById('edit-status').className = 'status-msg';
      document.getElementById('edit-modal').classList.add('show');
    }

    function closeEditModal() {
      byId('edit-url').value='';byId('edit-file').value='';editingSlug='';
      document.getElementById('edit-modal').classList.remove('show');
    }

    async function deleteProvider(slug) {
      if (!await ask('移除订阅','确认从订阅列表移除 "' + slug + '"？历史版本不会被删除。','移除',true)) return;
      const generation=sessionGeneration;
      const previous = cachedProviders.slice();
      renderProviders(cachedProviders.filter(p => p.slug !== slug));
      const res = await api('/api/providers/' + encodeURIComponent(slug), { method: 'DELETE' });
      if(generation!==sessionGeneration)return;
      if (res.ok) {
        showToast('已从订阅列表移除 ' + slug);
        invalidateSecondaryViews();
      } else {
        renderProviders(previous);
        showToast('删除失败: ' + res.error.message);
      }
    }

    async function deleteVersion(slug, versionId) {
      if (!await ask('确认删除','确认删除版本 ' + versionId.slice(0, 12) + '...？此操作不可恢复。','删除',true)) return;
      const generation=sessionGeneration;
      const previous = cachedHistoryEntries.slice();
      cachedHistoryEntries = cachedHistoryEntries.filter(entry =>
        entry.slug !== slug || entry.version.versionId !== versionId
      );
      renderHistory(cachedHistoryEntries, historyFilterSlug);
      const res = await api('/api/providers/' + encodeURIComponent(slug) + '/versions/' + encodeURIComponent(versionId), { method: 'DELETE' });
      if(generation!==sessionGeneration)return;
      if (res.ok) {
        showToast('已删除版本');
      } else {
        cachedHistoryEntries = previous;
        renderHistory(previous, historyFilterSlug);
        showToast('删除失败: ' + res.error.message);
      }
    }

    // --- History ---

    let cachedHistoryEntries = [];
    let historyFilterSlug = '';
    let historyRequest=0;

    async function loadHistory(options = {}) {
      historyLoaded = true;
      const request=++historyRequest;
      const status=byId('history-status');
      status.className='status-msg';
      if(!providersLoaded){
        await loadProviders({silent:true});
        if(!loggedIn||request!==historyRequest)return;
        if(!providersLoaded){
          historyLoaded=false;
          byId('history-list').textContent='';
          showStatus(status,false,'未能读取订阅，请刷新重试。');
          return;
        }
      }
      const slug = document.getElementById('history-slug').value;
      historyFilterSlug = slug;
      const el = document.getElementById('history-list');
      if (!options.silent && cachedHistoryEntries.length === 0) {
        el.innerHTML = '<div class="empty">加载中...</div>';
      }

      // Collect history entries — single slug or all providers
      let entries = []; // { slug, version, name }
      const slugs = slug ? [slug] : cachedProviders.map(p => p.slug);

      if (slugs.length === 0) {
        cachedHistoryEntries=[];
        el.innerHTML = '<div class="empty">暂无订阅</div>';
        return;
      }

      const results = await Promise.all(slugs.map(async s => ({
        slug: s,
        response: await api('/api/providers/' + encodeURIComponent(s) + '/history'),
      })));
      if(request!==historyRequest||!loggedIn)return;
      for (const result of results) {
        if (!result.response.ok || !result.response.data) continue;
        const name = cachedProviders.find(p => p.slug === result.slug)?.name || result.slug;
        for (const version of result.response.data) {
          entries.push({ slug: result.slug, version, name });
        }
      }

      cachedHistoryEntries = entries;
      const failed=results.filter(result=>!result.response.ok);
      if(failed.length){
        historyLoaded=false;
        showStatus(status,false,failed.length+' 个订阅的历史版本读取失败，请刷新重试。');
        if(!entries.length){el.textContent='';return;}
      }
      renderHistory(entries, slug);
    }

    async function showMeta(slug, versionId) {
      const entry = cachedHistoryEntries.find(item =>
        item.slug === slug && item.version.versionId === versionId
      );
      if (!entry) return;
      byId('meta-content').innerHTML=renderVersionDetails(entry);
      document.getElementById('meta-modal').classList.add('show');
    }

    function closeModal() {
      dismissModal(byId('meta-modal'));
    }

    async function doRollback(slug, versionId) {
      if (!await ask('恢复历史版本','确认回滚到版本 ' + versionId + '？','恢复版本',true)) return;
      const generation=sessionGeneration;
      const res = await api('/api/providers/' + encodeURIComponent(slug) + '/rollback', {
        method: 'POST',
        body: JSON.stringify({ versionId }),
      });
      if(generation!==sessionGeneration)return;
      if (res.ok) {
        showToast('回滚成功');loadProviders({silent:true});
        loadHistory({ silent: true });
      } else {
        showToast('回滚失败: ' + res.error.message);
      }
    }

    async function downloadVersion(slug, versionId) {
      try {
        const resp = await authenticatedFetch('/api/providers/' + encodeURIComponent(slug) + '/versions/' + encodeURIComponent(versionId) + '/yaml');
        if (!resp.ok) {
          const err = await resp.json();
          showToast('下载失败: ' + (err.error?.message || '未知错误'));
          return;
        }
        const blob = await resp.blob();
        const cd = resp.headers.get('Content-Disposition');
        const filename = cd ? cd.split('filename=')[1]?.replace(/"/g, '') : slug + '-' + versionId + '.yaml';
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
      } catch (e) {
        showToast('下载失败: ' + e.message);
      }
    }

    // --- Export ---

    async function downloadExport(endpoint, statusId, fallbackName) {
      const statusEl = document.getElementById(statusId);
      showStatus(statusEl, true, '正在导出...');
      try {
        const resp = await authenticatedFetch(endpoint);
        if (!resp.ok) {
          let message = '导出失败';
          try {
            const err = await resp.json();
            message = err.error?.message || message;
          } catch {}
          showStatus(statusEl, false, message);
          return;
        }
        const blob = await resp.blob();
        const cd = resp.headers.get('Content-Disposition');
        const filename = cd ? cd.split('filename=')[1]?.replace(/"/g, '') : fallbackName;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
        showStatus(statusEl, true, '导出完成: ' + filename);
      } catch (e) {
        showStatus(statusEl, false, '导出失败: ' + e.message);
      }
    }

    async function doUnifiedExport() {
      await downloadExport('/api/unified-export', 'unified-export-status', '通用-backup-v1.zip');
    }

    // --- WebDAV sync ---

    async function loadWebDAVConfig() {
      try {
        const generation=sessionGeneration;
        const res = await api('/api/webdav/config');
        if(generation!==sessionGeneration)return;
        if(!res.ok){
          webdavLoaded=false;
          showStatus(byId('webdav-status'),false,'读取配置失败，请重新进入备份页。');
          return;
        }
        if (res.ok && res.data) {
          document.getElementById('webdav-url').value = res.data.url || '';
          document.getElementById('webdav-username').value = res.data.username || '';
          document.getElementById('webdav-password').value = res.data.password || '';
          document.getElementById('webdav-remote-path').value = res.data.remotePath || '/mihomo-vault/通用-backup-v1.zip';
        }
      } catch {}
    }

    async function saveWebDAVConfig() {
      const el = document.getElementById('webdav-status');
      const config = {
        url: document.getElementById('webdav-url').value.trim(),
        username: document.getElementById('webdav-username').value.trim(),
        password: document.getElementById('webdav-password').value,
        remotePath: document.getElementById('webdav-remote-path').value.trim() || '/mihomo-vault/通用-backup-v1.zip',
      };
      if (!config.url || !config.username) {
        showStatus(el, false, '地址和用户名为必填');
        return;
      }
      try {
        const res = await api('/api/webdav/config', { method: 'POST', body: JSON.stringify(config) });
        if (res.ok) {
          byId('webdav-password').value='***';
          showStatus(el, true, '配置已保存');
        }
        else showStatus(el, false, '保存失败: ' + (res.error?.message || res.error || '未知错误'));
      } catch (e) {
        showStatus(el, false, '保存失败: ' + e.message);
      }
    }

    async function testWebDAV() {
      const el = document.getElementById('webdav-status');
      showStatus(el, true, '正在测试连接...');
      try {
        const res = await api('/api/webdav/test');
        if (res.ok) showStatus(el, true, '连接成功');
        else showStatus(el, false, '连接失败: ' + (res.error?.message || res.error || '未知错误'));
      } catch (e) {
        showStatus(el, false, '测试失败: ' + e.message);
      }
    }

    async function pushWebDAV() {
      if(!await ask('推送到 WebDAV','将使用已保存的 WebDAV 配置，远端同名文件可能会被覆盖。','确认推送'))return;
      const el = document.getElementById('webdav-status');
      showStatus(el, true, '正在导出并推送到 WebDAV...');
      try {
        const res = await api('/api/webdav/push', { method: 'POST' });
        if (res.ok) showStatus(el, true, '推送成功');
        else showStatus(el, false, '推送失败: ' + (res.error?.message || res.error || '未知错误'));
      } catch (e) {
        showStatus(el, false, '推送失败: ' + e.message);
      }
    }

    async function pullWebDAV() {
      const generation=sessionGeneration;
      const el = document.getElementById('webdav-status');
      showStatus(el, true, '正在列出备份文件...');
      try {
        const listRes = await api('/api/webdav/list');
        if(generation!==sessionGeneration||currentTab!=='backup')return;
        if (!listRes.ok || !listRes.files || listRes.files.length === 0) {
          showStatus(el, false, listRes.error?.message || listRes.error || 'WebDAV 上没有备份文件');
          return;
        }
        const files = listRes.files;
        showBackupPicker(files);
      } catch (e) {
        showStatus(el, false, '列出文件失败: ' + e.message);
      }
    }

    function importWarning(data) {
      const missing = [];
      if (data?.settingsSaved === false) missing.push('上游地址');
      if (data?.orderSaved === false) missing.push('顺序和当前选择');
      return missing.length ? '，但部分设置未保存（' + missing.join('、') + '）' : '';
    }

    async function doPullWebDAV(fileName) {
      const el = document.getElementById('webdav-status');
      if (!await ask('导入备份','确认导入 ' + fileName + '？将验证后覆盖当前订阅。','确认导入',true)) return;
      showStatus(el, true, '正在从 WebDAV 拉取并导入...');
      try {
        const res = await api('/api/webdav/pull', { method: 'POST', body: JSON.stringify({ fileName }) });
        if (res.ok) {
          const count = res.data?.providers?.length || 0;
          const warning = importWarning(res.data);
          showStatus(el, !warning, '已提交 ' + count + ' 个订阅' + warning);
          loadProviders();
          invalidateSecondaryViews();
        } else {
          showStatus(el, false, '导入失败: ' + (res.error?.message || res.error || '未知错误'));
        }
      } catch (e) {
        showStatus(el, false, '导入失败: ' + e.message);
      }
    }

    // --- Unified import ---

    const MAX_UNIFIED_IMPORT_BYTES = 20 * 1024 * 1024;

    function formatImportProviders(providers) {
      if (!Array.isArray(providers) || providers.length === 0) return '';
      let html = '<ul class="import-result">';
      for (const provider of providers) {
        html += '<li><span class="mono">' + esc(provider.slug || '') + '</span> — <span class="mono">' + esc(provider.versionId || '') + '</span></li>';
      }
      return html + '</ul>';
    }

    function showImportResult(kind, message, providers) {
      const el = document.getElementById('import-status');
      let html = '<div>' + esc(message) + '</div>';
      html += formatImportProviders(providers);
      el.innerHTML = html;
      el.className = 'status-msg show ' + kind;
    }

    // The file chosen through the drop zone. Kept beside the input because a
    // dropped file cannot be stored in input.files in every browser.
    let pendingImportFile = null;

    function syncImportPick() {
      const input = document.getElementById('import-file');
      const drop = document.getElementById('import-drop');
      const label = document.getElementById('import-file-name');
      const button = document.getElementById('import-button');
      const file = input.files && input.files[0] ? input.files[0] : pendingImportFile;
      pendingImportFile = file || null;
      if (file) {
        label.textContent = file.name + ' · ' + (file.size / 1024 / 1024).toFixed(2) + ' MiB';
        drop.classList.add('has-file');
        button.disabled = false;
      } else {
        label.textContent = '选择 ZIP 文件';
        drop.classList.remove('has-file');
        button.disabled = true;
      }
    }

    function bindImportDrop() {
      const input = document.getElementById('import-file');
      const drop = document.getElementById('import-drop');
      input.addEventListener('change',()=>{pendingImportFile=null;syncImportPick()});
      // The dashed border promises a drop zone, so it has to accept one.
      drop.addEventListener('dragover', event => {
        event.preventDefault();
        drop.classList.add('dragover');
      });
      drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
      drop.addEventListener('drop', event => {
        event.preventDefault();
        drop.classList.remove('dragover');
        const dropped = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : null;
        if (!dropped) return;
        pendingImportFile = dropped;
        try {
          const transfer = new DataTransfer();
          transfer.items.add(dropped);
          input.files = transfer.files;
        } catch {
          // Older browsers refuse the assignment; the pending file still works.
        }
        syncImportPick();
      });
      syncImportPick();
    }

    async function doUnifiedImport() {
      const input = document.getElementById('import-file');
      const button = document.getElementById('import-button');
      const file = (input.files && input.files[0]) || pendingImportFile;
      if (!file) {
        showImportResult('error', '请先选择订阅备份 ZIP', [], '');
        return;
      }
      if (file.size === 0) {
        showImportResult('error', '所选 ZIP 为空', [], '');
        return;
      }
      if (file.size > MAX_UNIFIED_IMPORT_BYTES) {
        showImportResult('error', '所选 ZIP 超过 20 MiB 限制', [], '');
        return;
      }
      const sizeMiB = (file.size / 1024 / 1024).toFixed(2);
      if (!await ask('导入订阅备份','确认导入“' + file.name + '”（' + sizeMiB + ' MiB）？导入会创建可回滚的新版本。','确认导入',true)) return;

      button.disabled = true;
      showImportResult('success', '正在验证并导入，请勿关闭页面…', [], '');
      try {
        const resp = await authenticatedFetch('/api/unified-import', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/zip',
          },
          body: file,
        });
        let result;
        try {
          result = await resp.json();
        } catch {
          showImportResult('error', '导入失败：服务器响应格式无效', [], '');
          return;
        }
        if (resp.ok && result.ok) {
          const providers = result.data?.providers || [];
          const warning = importWarning(result.data);
          if (warning) showImportResult('error', '订阅已导入' + warning, providers);
          else showImportResult('success', '订阅备份导入成功', providers);
          input.value = '';
          pendingImportFile = null;
          invalidateSecondaryViews();
          await loadProviders({ silent: true });
          return;
        }
        const code = result.error?.code || 'IMPORT_FAILED';
        const message = result.error?.message || '导入失败';
        const committed = result.data?.committedProviders || [];
        if (resp.status === 409 && committed.length > 0) {
          showImportResult('warning', '部分订阅已提交，随后发生并发冲突（' + code + '）：' + message, committed, '');
          invalidateSecondaryViews();
          await loadProviders({ silent: true });
        } else {
          showImportResult('error', '导入失败（' + code + '）：' + message, [], '');
        }
      } catch (error) {
        showImportResult('error', '导入失败：网络请求未完成', [], '');
      } finally {
        // Re-derive the button state instead of blindly re-enabling it: after a
        // successful import the picker is empty again and the button must go back
        // to disabled.
        syncImportPick();
      }
    }

    // Escapes for HTML text, attribute values, and single/double quoted inline
    // JS string literals alike — values reach all three contexts.
    const ESC_MAP = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
      '\`': '&#96;',
      '=': '&#61;'
    };
    function esc(s) {
      if (s === null || s === undefined) return '';
      return String(s).replace(/[&<>"'\`=]/g, (c) => ESC_MAP[c]);
    }

    // --- LLM credential vault ---
    // Credentials are stored encrypted and are only ever read back through the
    // explicit reveal action. Plaintext is never persisted in the DOM, in web
    // storage, or in the URL.

    let llmKeys = [];
    let llmLoaded = false;
    let llmEditingSlug = null;

    function setLlmStatus(ok, msg) {
      showStatus(document.getElementById('llm-status'), ok, msg);
    }

    // Mutations are reflected locally instead of refetching the whole list, so
    // adding/editing/deleting shows up on the same tick as the response.
    function upsertLlmKeyLocal(entry) {
      const existing = llmKeys.filter((item) => item.slug === entry.slug)[0];
      const merged = {
        slug: entry.slug,
        name: entry.name,
        provider: '',
        baseUrl: '',
        models: [],
        tags: [],
        hint: { last4: '', length: 0 },
        secretPresent: true,
        createdAt: entry.updatedAt,
        ...(existing || {}),
        ...entry,
      };
      llmKeys = [merged].concat(
        llmKeys.filter((item) => item.slug !== entry.slug),
      );
      llmLoaded = true;
      renderLlmKeys(llmKeys);
    }

    function removeLlmKeyLocal(slug) {
      llmKeys = llmKeys.filter((item) => item.slug !== slug);
      renderLlmKeys(llmKeys);
    }

    function maskedLlmHint(item) {
      if (!item.secretPresent) return '密文缺失';
      const hint = item.hint || {};
      const tail = hint.last4 ? hint.last4 : '****';
      return '••••••••' + esc(tail);
    }

    ${libraryScript}
    async function loadLlmKeys(opts) {
      const silent = !!(opts && opts.silent);
      if (!silent) setLlmStatus(true, '正在加载…');
      const generation=sessionGeneration;
      try {
        const result = await api('/api/llm/keys');
        if(generation!==sessionGeneration)return;
        if (!result.ok) {
          renderLlmKeys([]);
          setLlmStatus(false, result.error && result.error.message ? result.error.message : '加载失败');
          return;
        }
        llmKeys = (result.data && result.data.keys) || [];
        llmLoaded = true;
        renderLlmKeys(llmKeys);
        const storeNote = document.getElementById('llm-store-note');
        if (result.data && result.data.storeAvailable === false) {
          showStatus(storeNote, false, '当前实例没有配置有效的 INSTANCE_SECRET，无法新增或查看密钥。请在 Worker 中设置至少 32 字节的 INSTANCE_SECRET 后重试。');
        } else {
          storeNote.className = 'status-msg';
          storeNote.textContent = '';
        }
        if(!silent)byId('llm-status').className='status-msg';
      } catch (error) {
        setLlmStatus(false, error && error.message ? error.message : '加载失败');
      }
    }

    function openLlmModal(slug) {
      llmEditingSlug = slug || null;
      let editing = null;
      for (let index = 0; index < llmKeys.length; index++) {
        if (llmKeys[index].slug === slug) editing = llmKeys[index];
      }
      document.getElementById('llm-name').value = editing ? editing.name : '';
      document.getElementById('llm-slug').value = editing ? editing.slug : '';
      document.getElementById('llm-api-key').value = '';
      const status = document.getElementById('llm-modal-status');
      status.className = 'status-msg';
      status.textContent = '';
      document.getElementById('llm-modal').classList.add('show');
    }

    function closeLlmModal() {
      document.getElementById('llm-api-key').value = '';
      document.getElementById('llm-modal').classList.remove('show');
      llmEditingSlug = null;
    }

    // Add form (下方「添加大模型密钥」), mirrors the subscription add flow.
    async function saveLlmKey() {
      const status = document.getElementById('llm-add-status');
      const name = document.getElementById('llm-add-name').value.trim();
      const slug = document.getElementById('llm-add-slug').value.trim();
      const apiKey = document.getElementById('llm-add-key').value.trim();
      if (!name || !slug || !apiKey) {
        showStatus(status, false, '请填写所有字段');
        return;
      }
      // Render the row on the same tick as the click, then reconcile with the
      // server. R2 round trips cost a few hundred ms each, so waiting for them
      // before showing anything is what made adding feel slow.
      const generation=sessionGeneration;
      const previous = llmKeys.filter((item) => item.slug === slug)[0] || null;
      const optimistic = {
        slug: slug,
        name: name,
        hint: { last4: apiKey.slice(-4), length: apiKey.length },
        secretPresent: true,
        updatedAt: new Date().toISOString(),
      };
      upsertLlmKeyLocal(optimistic);
      showStatus(status, true, '正在保存...');
      try {
        const result = await api('/api/llm/keys', {
          method: 'POST',
          body: JSON.stringify({ slug: slug, name: name, apiKey: apiKey }),
        });
        if(generation!==sessionGeneration)return;
        if (!result.ok) {
          // Roll the optimistic row back to whatever was there before.
          if (previous) upsertLlmKeyLocal(previous);
          else removeLlmKeyLocal(slug);
          showStatus(status, false, result.error && result.error.message ? result.error.message : '保存失败');
          return;
        }
        document.getElementById('llm-add-name').value = '';
        document.getElementById('llm-add-slug').value = '';
        document.getElementById('llm-add-key').value = '';
        closeLlmAdd();setLlmStatus(true, '已添加：' + name);
      } catch (error) {
        if(generation!==sessionGeneration)return;
        if (previous) upsertLlmKeyLocal(previous);
        else removeLlmKeyLocal(slug);
        showStatus(status, false, error && error.message ? error.message : '保存失败');
      }
    }

    // Edit modal: only 名称 and（可选）轮换 API 密钥。
    async function saveLlmEdit() {
      const status = document.getElementById('llm-modal-status');
      const name = document.getElementById('llm-name').value.trim();
      const apiKey = document.getElementById('llm-api-key').value.trim();
      if (!name) {
        showStatus(status, false, '名称不能为空');
        return;
      }
      showStatus(status, true, '正在保存...');
      const button=byId('llm-edit-save');
      if(button.disabled)return;
      button.disabled=true;
      const editingSlug = llmEditingSlug;
      const generation=sessionGeneration;
      try {
        const payload = { name: name };
        if (apiKey) payload.apiKey = apiKey;
        const result = await api('/api/llm/keys/' + encodeURIComponent(editingSlug), {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if(generation!==sessionGeneration)return;
        if (!result.ok) {
          showStatus(status, false, result.error && result.error.message ? result.error.message : '保存失败');
          return;
        }
        if(llmEditingSlug===editingSlug)closeLlmModal();
        const entry = {
          slug: editingSlug,
          name: name,
          updatedAt: new Date().toISOString(),
        };
        if (apiKey) {
          entry.hint = { last4: apiKey.slice(-4), length: apiKey.length };
          entry.secretPresent = true;
        }
        upsertLlmKeyLocal(entry);
        setLlmStatus(true, '已更新：' + name);
      } catch (error) {
        showStatus(status, false, error && error.message ? error.message : '保存失败');
      } finally {
        button.disabled=false;
      }
    }

    // --- View a credential ---
    // Only an explicit view populates the dialog. Direct copies stay out of the DOM.

    let llmViewSlug = null;
    let llmViewSecret = null;
    let llmViewRequest = 0;

    async function fetchLlmSecret(slug) {
      const result = await api('/api/llm/keys/' + encodeURIComponent(slug) + '/reveal', {
        method: 'POST',
      });
      if (!result.ok) {
        throw new Error(result.error && result.error.message ? result.error.message : '读取失败');
      }
      const secret = result.data && result.data.apiKey ? result.data.apiKey : '';
      if (!secret) throw new Error('服务器未返回密钥');
      return secret;
    }

    let copyingLlm = false;
    async function copyLlmDirect(slug, button) {
      if (!loggedIn || copyingLlm || button.disabled) return;
      const generation = sessionGeneration;
      const active = () => loggedIn && generation === sessionGeneration && button.isConnected && currentTab === 'llm';
      if (!navigator.clipboard) return showToast('无法使用剪贴板，请点「查看」手动复制');
      copyingLlm = true;
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      let loaded = false;
      try {
        const read = async () => {
          const key = await fetchLlmSecret(slug);
          if (!active()) throw Error('已取消');
          loaded = true;
          return key;
        };
        // Safari requires the write to start during the click, before the POST completes.
        if (typeof ClipboardItem === 'function' && navigator.clipboard.write) {
          const data = read().then(key => new Blob([key], {type:'text/plain'}));
          // A denied write can reject before the browser consumes the item.
          data.catch(() => {});
          await navigator.clipboard.write([new ClipboardItem({'text/plain':data})]);
        } else {
          const key = await read();
          if (!active()) return;
          await navigator.clipboard.writeText(key);
        }
        if (active()) showToast('密钥已复制');
      } catch (error) {
        if (active()) showToast(loaded || error?.name === 'NotAllowedError'
          ? '无法写入剪贴板，请点「查看」手动复制' : '密钥读取失败，请重试');
      } finally {
        if (generation === sessionGeneration) copyingLlm = false;
        button.disabled = false;
        button.removeAttribute('aria-busy');
      }
    }

    async function openLlmView(slug) {
      const view=++llmViewRequest;
      byId('llm-copy').disabled=true;
      llmViewSlug = slug;
      llmViewSecret = null;
      const box = document.getElementById('llm-view-secret');
      const status = document.getElementById('llm-view-status');
      // The row this was opened from is always in the list cache, so the title
      // is correct before the key arrives; fall back to the slug just in case.
      const cached = llmKeys.filter((item) => item.slug === slug)[0];
      document.getElementById('llm-view-title').textContent =
        cached && cached.name ? cached.name : slug;
      box.textContent = '正在读取...';
      status.className = 'status-msg';
      status.textContent = '';
      document.getElementById('llm-view-modal').classList.add('show');
      try {
        const plain = await fetchLlmSecret(slug);
        if(view!==llmViewRequest||llmViewSlug!==slug||!loggedIn)return;
        llmViewSecret=plain;
        box.textContent = llmViewSecret;
        byId('llm-copy').disabled=false;
      } catch (error) {
        if(view!==llmViewRequest||llmViewSlug!==slug||!loggedIn)return;
        box.textContent = '';
        showStatus(status, false, error && error.message ? error.message : '读取失败');
      }
    }

    async function copyLlmPlain() {
      const status = document.getElementById('llm-view-status');
      try {
        if (!llmViewSecret) return;
        await navigator.clipboard.writeText(llmViewSecret);
        showStatus(status, true, '已复制到剪贴板');
      } catch (error) {
        // Clipboard blocked (non-secure context, permission, older browser):
        // the value is already on screen, so point the user at it.
        showStatus(
          status,
          false,
          llmViewSecret ? '无法写入剪贴板，请长按上方密钥手动复制' : error && error.message ? error.message : '复制失败'
        );
      }
    }

    function closeLlmView() {
      ++llmViewRequest;
      byId('llm-copy').disabled=true;
      llmViewSecret = null;
      llmViewSlug = null;
      document.getElementById('llm-view-secret').textContent = '';
      document.getElementById('llm-view-modal').classList.remove('show');
    }

    async function removeLlmKey(slug) {
      if (!await ask('确认删除','删除密钥“' + slug + '”？此操作无法撤销。','删除',true)) return;
      try {
        const result = await api('/api/llm/keys/' + encodeURIComponent(slug), { method: 'DELETE' });
        if (!result.ok) {
          setLlmStatus(false, result.error && result.error.message ? result.error.message : '删除失败');
          return;
        }
        removeLlmKeyLocal(slug);
        setLlmStatus(true, '已删除');
      } catch (error) {
        setLlmStatus(false, error && error.message ? error.message : '删除失败');
      }
    }

    bindImportDrop();
    queueMicrotask(() => checkSession());
  </script>
</body>
</html>`;
}

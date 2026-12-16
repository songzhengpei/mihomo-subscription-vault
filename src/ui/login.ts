import { appName, brand, favicon } from "./identity.ts";
import { landscape } from "./landscape.ts";
import { baseStyles } from "./styles.ts";

export const loginForm = `
<div id="auth-screen">
  <div class="auth-box">
    <div class="auth-cover">
      <h1>${brand}</h1>
      ${landscape}
      <span class="cover-caption" lang="en">Mihomo Subscription Vault</span>
    </div>
    <div class="auth-content">
      <h2 id="auth-title">账号登录</h2>
      <p>管理你的订阅、API 密钥与备份</p>
      <form id="auth-form" aria-labelledby="auth-title" method="post" onsubmit="doAuth(event)">
        <div class="auth-field">
          <label for="username-input">用户名</label>
          <input type="text" id="username-input" name="username" placeholder="请输入用户名" autocomplete="username" autocapitalize="none" spellcheck="false" required>
        </div>
        <div class="auth-field">
          <label for="password-input">密码</label>
          <div class="password-wrap">
            <input type="password" id="password-input" name="password" placeholder="请输入密码" autocomplete="current-password" required>
            <button type="button" id="password-toggle" onclick="togglePassword()" aria-label="显示密码" aria-controls="password-input">
              <svg class="icon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
                <path d="M2 12Q6 4 12 4t10 8q-4 8-10 8T2 12Z"/><circle cx="12" cy="12" r="3.5"/>
                <path class="slash" d="M3 3l18 18"/>
              </svg>
            </button>
          </div>
        </div>
        <div id="auth-error" role="alert" aria-live="polite"></div>
        <button id="login-button" type="submit" class="btn btn-primary">
          <span>登录</span>
          <svg class="icon" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
        </button>
      </form>
    </div>
  </div>
</div>`;

export const loginScript = `
function showLogin() {
  document.title = '登录 · ${appName}';
  document.getElementById('auth-screen').style.display = 'grid';
  document.getElementById('auth-error').textContent = '';
  const input = document.getElementById('password-input');
  input.value = '';
  input.type = 'password';
  document.getElementById('password-toggle').setAttribute('aria-label', '显示密码');
  if (matchMedia('(pointer: fine)').matches) document.getElementById('username-input').focus();
}

function togglePassword() {
  const input = document.getElementById('password-input');
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  document.getElementById('password-toggle').setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
  input.focus();
}

async function doAuth(event) {
  event.preventDefault();
  const button = document.getElementById('login-button');
  if (button.disabled) return;
  const username = document.getElementById('username-input').value.trim();
  const passwordInput = document.getElementById('password-input');
  const password = passwordInput.value;
  const error = document.getElementById('auth-error');
  if (!username || !password) {
    error.textContent = '请输入用户名和密码';
    return;
  }
  error.textContent = '';
  button.disabled = true;
  button.firstElementChild.textContent = '正在登录…';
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
    openWorkspace();
  } catch {
    error.textContent = '无法连接到服务，请检查网络后重试';
  } finally {
    button.disabled = false;
    button.firstElementChild.textContent = '登录';
  }
}`;

export const loginStyles = `
#auth-screen {
  display: none;
  min-height: 100vh;
  min-height: 100svh;
  place-items: center;
  padding: 36px 5vw;
  background: radial-gradient(ellipse at 25% 35%, color-mix(in srgb, var(--paper) 91%, #ffa35a), transparent 70%);
}
.auth-box {
  display: grid;
  grid-template-columns: 1fr 1.06fr;
  width: min(970px, 100%);
  background: var(--menu);
  border: 1px solid var(--line);
  border-radius: 28px;
  padding: 10px;
  box-shadow: 0 3px 6px #38210a05, 0 22px 62px -20px #42240523;
}
.auth-cover {
  position: relative;
  display: grid;
  grid-template-rows: auto 1fr auto;
  overflow: hidden;
  padding: 36px 0;
  border-radius: 20px;
  background:
    radial-gradient(color-mix(in srgb, var(--accent) 16%, transparent) .75px, transparent 1px) center / 16px 16px,
    linear-gradient(145deg, color-mix(in srgb, var(--menu) 92%, #ffac69), color-mix(in srgb, var(--menu) 58%, #ffad63));
}
.auth-cover h1, .cover-caption {
  margin: 0 36px;
  line-height: 1;
}
.auth-cover .wordmark {
  font-size: 26px;
}
.folio {
  width: 100%;
  align-self: center;
  color: var(--accent);
}
.trace {
  opacity: .46;
}
.cover-caption {
  font: 12px/1.5 var(--mono);
  color: var(--sub);
  text-transform: uppercase;
  letter-spacing: .115em;
}
.auth-content {
  width: min(352px, 82%);
  place-self: center;
  padding: 64px 0;
}
.auth-content h2 {
  font-size: 30px;
  line-height: 1.35;
}
.auth-content p {
  margin-top: 8px;
  font-size: 15px;
  color: var(--muted);
}
#auth-form {
  margin-top: 36px;
}
.auth-field + .auth-field {
  margin-top: 20px;
}
.auth-field label {
  display: block;
  margin-bottom: 8px;
  font-size: 14px;
  font-weight: 550;
}
.auth-field input {
  min-height: 50px;
  padding: 10px 14px;
  font-size: 16px;
}
.auth-field input::placeholder {
  font-size: 15px;
}
#login-button {
  width: 100%;
  min-height: 50px;
  margin-top: 30px;
  gap: 12px;
  font-size: 16px;
  letter-spacing: .09em;
}
#login-button:disabled svg, #password-input[type="password"] + button .slash {
  display: none;
}
#auth-error:not(:empty) {
  font-size: 14px;
  color: var(--bad);
  margin-top: 12px;
}
.password-wrap {
  position: relative;
}
.password-wrap input {
  padding-right: 52px;
}
#password-toggle {
  position: absolute;
  right: 4px;
  top: calc(50% - 22px);
  width: 44px;
  height: 44px;
  color: var(--muted);
}
@media (max-width: 760px) {
  #auth-screen {
    padding: 22px 4vw;
  }
  .auth-box {
    width: min(432px, 100%);
    grid-template-columns: 1fr;
    padding: 7px;
    border-radius: 23px;
  }
  .auth-cover {
    display: flex;
    align-items: center;
    padding: 0;
    height: clamp(108px, 19svh, 158px);
    border-radius: 17px;
  }
  .auth-cover h1 {
    margin: 0 0 0 6%;
  }
  .auth-cover .wordmark { font-size: 22px; }
  .cover-caption { display: none; }
  .folio {
    position: absolute;
    right: -3%;
    width: 56%;
    height: 100%;
  }
  .auth-content {
    width: 88%;
    padding: 30px 0 22px;
  }
  .auth-content h2 { font-size: 25px; }
  #auth-form { margin-top: 24px; }
  #login-button { margin-top: 24px; }
}
@media (max-height: 570px) {
  #auth-screen { padding-block: 8px; }
  .auth-content { padding-block: 16px; }
  .auth-cover { padding-block: 12px; }
  #auth-form, .auth-field + .auth-field, #login-button { margin-top: 14px; }
  .auth-content p, .cover-caption { display: none; }
}
@media (max-height: 570px) and (max-width: 760px) {
  .auth-cover { height: 60px; }
  .folio { display: none; }
}
`;

// A direct visit needs only the login UI. After the cookie is set, reloading
// keeps the requested hash and lets the Worker return the full console.
export function getLoginHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
  <title>登录 · ${appName}</title>
  ${favicon}
  <style>${baseStyles}${loginStyles}</style>
</head>
<body>
  ${loginForm}
  <script>
    ${loginScript}
    function openWorkspace() { location.reload(); }
    showLogin();
  </script>
</body>
</html>`;
}

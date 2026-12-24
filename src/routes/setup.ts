import { readLimitedBody } from "../security/request-body.ts";
import { isValidInstanceSecret } from "../security/credential-crypto.ts";
import { appName, brand, favicon, themeInit } from "../ui/identity.ts";
import { baseStyles } from "../ui/styles.ts";
import type { Env } from "../types.ts";
import { hasAllowedWriteOrigin } from "../security/auth.ts";
import { checkAdminRateLimit } from "../security/admin-session.ts";
import {
  createInstanceConfiguration,
  hasLegacyConfiguration,
  isInstanceConfigured,
  secretsMatch,
} from "../services/instance-config.ts";

const MAX_SETUP_BODY_BYTES = 4096;

interface SetupBody {
  instanceSecret: string;
  username: string;
  password: string;
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function setupPageResponse(secretAvailable: boolean): Response {
  const disabled = secretAvailable ? "" : " disabled";
  const notice = secretAvailable
    ? "请输入部署时设置的 INSTANCE_SECRET，然后创建管理员账号。"
    : "部署缺少 INSTANCE_SECRET。请先在 Worker 的 Variables and Secrets 中添加至少 32 字节的 Secret。";
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>初始化 · ${appName}</title>
  ${themeInit}
  ${favicon}
  <style>
    ${baseStyles}
    body{min-height:100vh;display:grid;place-items:center;padding-block:32px}
    main{overflow-wrap:anywhere;width:min(420px,calc(100% - 48px))}
    header{padding-bottom:20px;border-bottom:1px solid var(--line)}
    h1{font-size:24px;margin:32px 0 8px}
    p{color:var(--muted);margin:0 0 24px}
    .field{margin:16px 0}
    label{display:block;font-weight:550;margin-bottom:7px}
    input{font-size:16px}
    .btn{margin-top:10px;width:100%}
    .message{min-height:24px;margin-top:14px;color:var(--bad);white-space:pre-wrap}
    .result{display:none;margin-top:20px;padding-top:16px;border-top:1px solid var(--line)}
    .result p{margin:4px 0 16px}
    .token-label{display:flex;align-items:center;justify-content:space-between;gap:12px}
    .token-label .btn{width:auto;margin:0;font-size:13px;padding:5px 12px}
    .result code{display:block;overflow-wrap:anywhere;margin:6px 0 18px;user-select:all}
    .result a{color:var(--ink);font-weight:600}
  </style>
</head>
<body>
  <main>
    <header>${brand}</header>
    <h1>初始化${appName}</h1>
    <p>${notice}</p>
    <form id="setup-form">
      <div class="field"><label for="instance-secret">INSTANCE_SECRET</label><input id="instance-secret" type="password" autocomplete="off" required${disabled}></div>
      <div class="field"><label for="username">管理员用户名</label><input id="username" value="admin" minlength="3" maxlength="64" autocomplete="username" required${disabled}></div>
      <div class="field"><label for="password">管理员密码</label><input id="password" placeholder="至少 12 个字符" type="password" minlength="12" maxlength="128" autocomplete="new-password" required${disabled}></div>
      <div class="field"><label for="password-confirm">确认密码</label><input id="password-confirm" type="password" minlength="12" maxlength="128" autocomplete="new-password" required${disabled}></div>
      <button class="btn btn-primary" id="submit" type="submit"${disabled}>完成初始化</button>
    </form>
    <div id="message" class="message" role="alert"></div>
    <section id="result" class="result">
      <strong>初始化完成</strong>
      <p>以下 Token 只显示一次，请妥善保存。日常登录只需用户名和密码。</p>
      <div class="token-label">管理 API Token<button class="btn" type="button" data-copy="admin-token" aria-live="polite">复制管理 Token</button></div>
      <code id="admin-token"></code>
      <div class="token-label">下载 Token<button class="btn" type="button" data-copy="download-token" aria-live="polite">复制下载 Token</button></div>
      <code id="download-token"></code>
      <a href="/admin">进入管理后台 →</a>
    </section>
  </main>
  <script>
    const form=document.getElementById('setup-form');
    for (const button of document.querySelectorAll('[data-copy]')) {
      const label = button.textContent;
      let reset;
      button.addEventListener('click', async () => {
        const value = document.getElementById(button.dataset.copy).textContent;
        if (!value || button.disabled) return;
        clearTimeout(reset);
        button.disabled = true;
        try {
          await navigator.clipboard.writeText(value);
          button.textContent = '已复制';
        } catch {
          button.textContent = '请手动复制';
        } finally {
          button.disabled = false;
          reset = setTimeout(() => { button.textContent = label; }, 2500);
        }
      });
    }
    form.addEventListener('submit',async(event)=>{
      event.preventDefault();
      const message=document.getElementById('message');
      const button=document.getElementById('submit');
      const password=document.getElementById('password').value;
      if(password!==document.getElementById('password-confirm').value){message.textContent='两次输入的密码不一致';return}
      message.textContent='';button.disabled=true;
      try{
        const response=await fetch('/api/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({instanceSecret:document.getElementById('instance-secret').value,username:document.getElementById('username').value,password})});
        const body=await response.json();
        if(!response.ok||!body.ok)throw new Error(body.error?.message||'初始化失败');
        document.getElementById('admin-token').textContent=body.data.adminToken;
        document.getElementById('download-token').textContent=body.data.downloadToken;
        form.reset();
        document.getElementById('result').style.display='block';
        form.style.display='none';
      }catch(error){message.textContent=error instanceof Error?error.message:'初始化失败';button.disabled=false}
    });
  </script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
    },
  });
}

async function readSetupBody(request: Request): Promise<SetupBody | null> {
  if (
    !request.headers
      .get("Content-Type")
      ?.toLowerCase()
      .startsWith("application/json")
  ) {
    return null;
  }
  try {
    const bytes = await readLimitedBody(request, MAX_SETUP_BODY_BYTES);
    if (!bytes) return null;
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof value !== "object" || value === null) return null;
    const body = value as Record<string, unknown>;
    if (
      typeof body.instanceSecret !== "string" ||
      body.instanceSecret.length === 0 ||
      body.instanceSecret.length > 1024 ||
      typeof body.username !== "string" ||
      typeof body.password !== "string"
    ) {
      return null;
    }
    const username = body.username.trim();
    if (
      username.length < 3 ||
      username.length > 64 ||
      body.password.length < 12 ||
      body.password.length > 128
    ) {
      return null;
    }
    return {
      instanceSecret: body.instanceSecret,
      username,
      password: body.password,
    };
  } catch {
    return null;
  }
}

export async function handleSetupRoute(
  request: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  if (path === "/setup") {
    if (request.method !== "GET") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { Allow: "GET" },
      });
    }
    const configured = await isInstanceConfigured(env);
    if (configured) {
      return Response.redirect(new URL("/admin", request.url).toString(), 302);
    }
    const secretAvailable = isValidInstanceSecret(env.INSTANCE_SECRET);
    return setupPageResponse(secretAvailable);
  }

  if (path !== "/api/setup") return null;
  if (request.method !== "POST") {
    return jsonResponse(
      { ok: false, error: { code: "METHOD_NOT_ALLOWED" } },
      405,
    );
  }
  if (!hasAllowedWriteOrigin(request)) {
    return jsonResponse(
      { ok: false, error: { code: "FORBIDDEN", message: "来源无效" } },
      403,
    );
  }
  const limited = await checkAdminRateLimit(request, env, "admin-setup");
  if (limited) return limited;
  if (hasLegacyConfiguration(env) || (await isInstanceConfigured(env))) {
    return jsonResponse(
      {
        ok: false,
        error: { code: "ALREADY_CONFIGURED", message: "实例已完成初始化" },
      },
      409,
    );
  }
  if (!isValidInstanceSecret(env.INSTANCE_SECRET)) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "INSTANCE_SECRET_REQUIRED",
          message: "请先配置至少 32 字节的 INSTANCE_SECRET",
        },
      },
      503,
    );
  }
  const body = await readSetupBody(request);
  if (!body) {
    return jsonResponse(
      {
        ok: false,
        error: { code: "INVALID_REQUEST", message: "初始化信息格式无效" },
      },
      400,
    );
  }
  if (!(await secretsMatch(body.instanceSecret, env.INSTANCE_SECRET))) {
    return jsonResponse(
      {
        ok: false,
        error: { code: "INVALID_SECRET", message: "INSTANCE_SECRET 不正确" },
      },
      401,
    );
  }
  try {
    const credentials = await createInstanceConfiguration(
      env,
      body.username,
      body.password,
    );
    return jsonResponse({ ok: true, data: credentials }, 201);
  } catch (error) {
    const message = error instanceof Error ? error.message : "初始化失败";
    const conflict = message === "实例已完成初始化";
    return jsonResponse(
      {
        ok: false,
        error: {
          code: conflict ? "ALREADY_CONFIGURED" : "SETUP_FAILED",
          message: conflict ? message : "初始化失败，请稍后重试",
        },
      },
      conflict ? 409 : 500,
    );
  }
}

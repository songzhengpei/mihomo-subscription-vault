import type { FetchMode } from "../types.ts";
import { VersionPublishError } from "./storage.ts";

export type UpdatePhase =
  | "metadata"
  | "fetch"
  | "validation"
  | "dependencies"
  | "render"
  | "publish"
  | "settings"
  | "sync";

export interface UpdateTrace {
  mode?: FetchMode | "upload";
  attempts?: {
    method: Exclude<FetchMode, "auto">;
    ms: number;
    status?: number;
    error?: string;
  }[];
  timings?: Partial<Record<UpdatePhase, number>>;
  failedAt?: UpdatePhase;
  bytes?: number;
  format?: "full-config" | "provider" | "uri-list" | "sip008";
  inline?: number;
  providers?: number;
  dependencyNodes?: number;
  excluded?: number;
  stagingSaved?: boolean;
  settingsSaved?: boolean;
}

// Allow only known relay codes. Neither the remote header nor the upstream
// error text (which can contain a credential or YAML excerpt) is a log field.
const relayReasons = {
  DNS_LOOKUP: "中继无法解析上游域名",
  TIMEOUT: "中继请求超时",
  RESPONSE_TOO_LARGE: "中继收到的订阅超过大小限制",
  RESPONSE_BODY: "中继未收到响应正文",
  REDIRECT_LIMIT: "中继重定向次数超限",
  FETCH_FAILED: "中继连接上游失败",
  URL_PRIVATE: "中继拒绝非公开目标地址",
  URL_FORMAT: "中继无法解析订阅地址",
  URL_PROTOCOL: "中继需要 HTTPS 地址",
  URL_PORT: "中继不接受该端口",
  URL_CREDENTIALS: "中继拒绝含用户名或密码的地址",
  USER_AGENT: "中继拒绝该客户端标识",
  REQUEST_TOO_LARGE: "中继请求超出大小限制",
  REQUEST_BODY: "中继无法解析请求",
};

const publishReasons = {
  VERSION_CONFLICT: "其他更新已写入新版本，请刷新后重试",
  VERSION_OBJECT_CONFLICT: "版本对象已存在，请重新发布",
  INVALID_INPUT: "发布参数未通过校验",
  INVALID_STORED_POINTER: "当前版本指针无效",
  STORED_VERSION_CORRUPTED: "已存版本完整性校验失败",
  PROVIDER_IDENTITY_CONFLICT: "订阅标识与已存版本冲突",
};

const fallback = {
  metadata: "读取当前版本或来源设置失败",
  fetch: "未能取得订阅内容",
  validation: "订阅内容未通过校验",
  dependencies: "无法读取关联订阅",
  render: "生成节点或完整配置失败",
  publish: "写入订阅版本失败",
  settings: "保存来源或发布记录失败",
  sync: "同步主配置失败",
};

export function failureSummary(error: unknown, phase?: UpdatePhase): string {
  if (
    error instanceof VersionPublishError &&
    Object.hasOwn(publishReasons, error.code)
  )
    return publishReasons[error.code] + "（" + error.code + "）";
  const message =
    (error instanceof Error ? error.message : String(error ?? "")).split(
      /\r?\n/,
      1,
    )[0] ?? "";
  if (message === "上游返回不完整的订阅，已停止发布") return message;
  if (
    message === "来源设置正在更新，请稍后重试" ||
    message === "来源更新已中断，请显式选择仅私有中继并在线更新"
  )
    return message;
  if (message === "订阅列表已变化，请刷新后重试") return message;
  if (message === "来源设置已变更，请刷新后重试") return message;
  if (/^YAML 解析失败/.test(message)) {
    const point = message.match(/\((\d{1,7}):(\d{1,6})\)/);
    const location = point
      ? "第 " + point[1] + " 行第 " + point[2] + " 列，"
      : "";
    const cause = /duplicated mapping key/i.test(message)
      ? "同一层级有重复的键"
      : /multiline key/i.test(message)
        ? "多行键写法有误，请检查冒号和缩进"
        : /indentation/i.test(message)
          ? "缩进不正确"
          : "语法错误，请检查缩进、冒号和引号";
    return "YAML " + location + cause;
  }
  if (/未找到 proxies/.test(message))
    return "未找到 proxies，也未识别到 URI 订阅或 SIP008 服务器列表";
  if (/响应体读取超时/.test(message)) return "响应体读取超时";
  if (/超过大小限制/.test(message)) return "订阅内容超过大小限制";
  if (/无法读取响应体/.test(message)) return "无法读取响应体";
  if (/内容为空/.test(message)) return "订阅内容为空";
  if (/内容是 HTML/.test(message))
    return "收到 HTML/XML 页面，请检查订阅地址或上游访问限制";
  if (/proxies 字段不是数组/.test(message))
    return "配置文件中 proxies 字段不是数组";
  if (/没有发现有效节点/.test(message)) return "订阅中没有发现有效节点";
  if (/^检测到/.test(message))
    return "不支持该客户端的完整配置，请改用 Mihomo YAML 或节点订阅";
  const invalid = message.match(
    /^第 (\d{1,7}) 个节点(不是有效对象|缺少有效的 name 或 type)/,
  );
  if (invalid) return invalid[0];
  if (/^节点 .*必要字段/.test(message)) return "节点缺少必要字段或字段格式无效";
  if (/内部依赖 Provider/.test(message))
    return "关联的 Provider 缺失或损坏，请先更新分订阅";
  if (/User-Agent 格式无效/.test(message)) return "User-Agent 格式无效";
  if (/重定向目标不安全/.test(message)) return "上游重定向目标未通过安全检查";
  if (/重定向次数超过/.test(message)) return "上游重定向次数超过限制";
  if (/中继未配置/.test(message)) return "私有中继未配置";
  if (/浏览器抓取服务未配置/.test(message)) return "浏览器抓取服务未配置";
  const code = message.match(/^私有兼容中继请求失败 \(([A-Z_]+)\)$/)?.[1];
  if (code && Object.hasOwn(relayReasons, code))
    return relayReasons[code as keyof typeof relayReasons] + "（" + code + "）";
  if (/中继响应无效|中继未返回/.test(message))
    return "私有中继响应无效，请检查中继服务";
  if (/中继/.test(message)) return "私有中继请求失败，请检查家庭中继连接";
  if (/浏览器抓取失败/.test(message)) return "浏览器抓取失败";
  const status = message.match(/^(?:上游返回 )?HTTP\s+([45]\d\d)\b/i);
  if (status) return "上游返回 HTTP " + status[1];
  if (/超时|timeout/i.test(message)) return "请求超时";
  if (/直连/.test(message)) return "直连上游失败";
  return phase ? fallback[phase] : "旧记录未保留可识别的错误原因";
}

export async function traceFetch<T extends { response: Response }>(
  trace: UpdateTrace,
  method: Exclude<FetchMode, "auto">,
  fn: () => Promise<T>,
): Promise<T> {
  const start = Date.now();
  const attempts = (trace.attempts ??= []);
  try {
    const result = await fn();
    attempts.push({
      method,
      ms: Date.now() - start,
      status: result.response.status,
    });
    return result;
  } catch (error) {
    const summary = failureSummary(error, "fetch");
    attempts.push({
      method,
      ms: Date.now() - start,
      error:
        summary === fallback.fetch
          ? {
              relay: "未收到中继的有效响应",
              browser: "浏览器抓取失败",
              direct: "直连上游失败",
            }[method]
          : summary,
    });
    throw error;
  }
}

import { validateSlug } from "../security/ssrf.ts";
import { validateVersionId } from "./storage.ts";

// A bounded, admin-only index. Never include upstream text, URLs, credentials,
// names or arbitrary error strings. Names come from the current provider list.
const KEY = "vault/activity/v1.json";
const LIMIT = 100;
export interface UpdateActivity {
  id: string;
  slug: string;
  started: number;
  done?: number;
  elapsed?: number;
  state: "success" | "partial" | "failure";
  method?: string;
  nodes?: number;
  version?: string;
  sync?: "updated" | "unchanged" | "failed";
  isNew?: boolean;
  settingsFailed?: boolean;
  reason?: string;
  legacy?: boolean;
}

export function failureSummary(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const status = message.match(/HTTP\s+([45]\d\d)\b/i);
  if (status) return "上游返回 HTTP " + status[1];
  if (/超时|timeout/i.test(message)) return "请求超时";
  if (/中继/.test(message)) return "中继获取失败";
  if (/校验|格式|解析|节点|YAML/i.test(message)) return "订阅内容未通过校验";
  if (/直连|网络/.test(message)) return "网络请求失败";
  if (/大小限制/.test(message)) return "订阅内容超过大小限制";
  return "更新失败";
}

// Bootstrap once from staging metadata. A raw fetch is not proof of publication.
// The order is based on upload time because request IDs are random.
async function legacyActivity(bucket: R2Bucket): Promise<UpdateActivity[]> {
  let cursor: string | undefined;
  let files: R2Object[] = [];
  const staging = /^providers\/([^/]+)\/staging\/([a-f0-9]{16})\.json$/;
  do {
    const page = await bucket.list({ prefix: "providers/", cursor });
    files.push(...page.objects.filter((o) => staging.test(o.key)));
    files.sort((a, b) => Number(b.uploaded) - Number(a.uploaded));
    files = files.slice(0, LIMIT);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  const result: UpdateActivity[] = [];
  for (let i = 0; i < files.length; i += 6) {
    await Promise.all(
      files.slice(i, i + 6).map(async (file) => {
        const [, slug, id] = staging.exec(file.key)!;
        if (!slug || !id || !validateSlug(slug)) return;
        const obj = await bucket.get(file.key);
        if (!obj) return;
        let value: Record<string, unknown>;
        try {
          value = await obj.json<Record<string, unknown>>();
        } catch {
          return;
        }
        if (
          !value ||
          (value.status !== "completed" && value.status !== "failed")
        )
          return;
        const started = Date.parse(String(value.fetchedAt));
        if (!Number.isFinite(started)) return;
        const failed = value.status === "failed";
        result.push({
          id,
          slug,
          started,
          legacy: true,
          state: failed ? "failure" : "success",
          version:
            typeof value.versionId === "string" &&
            validateVersionId(value.versionId)
              ? value.versionId
              : undefined,
          reason: failed ? failureSummary(value.error) : undefined,
        });
      }),
    );
  }
  return result.sort((a, b) => b.started - a.started);
}

interface Journal {
  entries: UpdateActivity[];
  clearedAt: number;
}
type Action = "read" | "clear" | UpdateActivity;

// Replace only the version we read. A clear leaves a marker so old staging
// files and delayed writes cannot repopulate the list.
export async function updateActivityLog(
  bucket: R2Bucket,
  action: Action,
): Promise<UpdateActivity[]> {
  const clearTime = Date.now();
  for (let attempt = 0; attempt < 5; attempt++) {
    const previous = await bucket.get(KEY);
    const journal: Journal = previous
      ? await previous.json<Journal>()
      : {
          entries: action === "clear" ? [] : await legacyActivity(bucket),
          clearedAt: 0,
        };
    if (action === "read" && previous) return journal.entries;
    if (action === "clear") {
      journal.clearedAt = Math.max(clearTime, journal.clearedAt);
      journal.entries = journal.entries.filter(
        (row) => (row.done ?? row.started) > journal.clearedAt,
      );
    } else if (action !== "read") {
      if ((action.done ?? action.started) <= journal.clearedAt)
        return journal.entries;
      journal.entries = journal.entries.filter((row) => row.id !== action.id);
      journal.entries.push(action);
      journal.entries.sort(
        (a, b) => (b.done ?? b.started) - (a.done ?? a.started),
      );
      journal.entries = journal.entries.slice(0, LIMIT);
    }
    try {
      const saved = await bucket.put(KEY, JSON.stringify(journal), {
        onlyIf: previous
          ? { etagMatches: previous.etag }
          : { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: "application/json" },
      });
      if (saved) return journal.entries;
    } catch (error) {
      if (!/429|too many requests|rate limit/i.test(String(error))) throw error;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, 140 * 2 ** attempt + Math.random() * 120),
    );
  }
  throw new Error("更新记录暂时不可用");
}

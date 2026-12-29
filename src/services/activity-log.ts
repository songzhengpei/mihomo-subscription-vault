import { validateSlug } from "../security/ssrf.ts";
import { failureSummary, type UpdateTrace } from "./update-diagnostics.ts";
import {
  getVersionKeys,
  isProviderVersionMeta,
  validateVersionId,
} from "./storage.ts";

// A bounded, admin-only index. Never include upstream text, URLs, credentials,
// names or arbitrary error strings. Names come from the current provider list.
const KEY = "vault/activity/v1.json";
const LIMIT = 100;
export const ACTIVITY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function isFreshActivity(row: UpdateActivity, now: number): boolean {
  const ts = row.done ?? row.started;
  return Number.isFinite(ts) && now - ts <= ACTIVITY_RETENTION_MS;
}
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
  shadowrocketSync?: { status: "failed" };
  isNew?: boolean;
  aggregateFailed?: boolean;
  settingsFailed?: boolean;
  reason?: string;
  legacy?: boolean;
  trace?: UpdateTrace;
}

// Old staging files contain raw errors. Extract only an allowlisted reason
// and counts. Only a matching published version can supply a node count.
async function enrich(
  bucket: R2Bucket,
  row: UpdateActivity,
  value: Record<string, unknown>,
) {
  if (
    typeof value.contentLength === "number" &&
    Number.isSafeInteger(value.contentLength) &&
    value.contentLength >= 0
  )
    row.trace = { bytes: value.contentLength };
  if (value.sourceUrl === "manual") row.method = "upload";
  if (value.status === "failed" && row.state === "failure" && value.error) {
    const reason = failureSummary(value.error);
    if (!reason.startsWith("旧记录")) row.reason = reason;
  }
  if (
    row.state !== "success" ||
    !row.version ||
    row.nodes !== undefined ||
    !validateVersionId(row.version)
  )
    return;
  const meta = await (
    await bucket.get(getVersionKeys(row.slug, row.version).meta)
  )
    ?.json()
    .catch(() => null);
  if (
    isProviderVersionMeta(meta) &&
    meta.providerSlug === row.slug &&
    meta.versionId === row.version
  )
    row.nodes = meta.nodeCount;
}

// Upgrade only rows already in the index, never restore a cleared record.
async function upgradeLog(bucket: R2Bucket, rows: UpdateActivity[]) {
  const pending = rows.filter(
    (r) =>
      !r.trace &&
      (r.legacy || r.state === "failure") &&
      validateSlug(r.slug) &&
      /^[a-f0-9]{16}$/.test(r.id),
  );
  for (let i = 0; i < pending.length; i += 6) {
    await Promise.all(
      pending.slice(i, i + 6).map(async (row) => {
        const key = "providers/" + row.slug + "/staging/" + row.id + ".json";
        const object = await bucket.get(key);
        if (!object) return;
        const data = await object
          .json<Record<string, unknown>>()
          .catch(() => null);
        if (data) await enrich(bucket, row, data);
      }),
    );
  }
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
        const row: UpdateActivity = {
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
        };
        await enrich(bucket, row, value);
        result.push(row);
      }),
    );
  }
  return result.sort((a, b) => b.started - a.started);
}

interface Journal {
  diagnosticsVersion?: number;
  entries: UpdateActivity[];
  clearedAt: number;
}
type Action = "read" | "clear" | UpdateActivity;

// Replace only the version we read. A clear leaves a marker so old staging
// files and delayed writes cannot repopulate the list.
export async function updateActivityLog(
  bucket: R2Bucket,
  action: Action,
  now = Date.now(),
): Promise<UpdateActivity[]> {
  const clearTime = now;
  for (let attempt = 0; attempt < 5; attempt++) {
    const previous = await bucket.get(KEY);
    const journal: Journal = previous
      ? await previous.json<Journal>()
      : {
          diagnosticsVersion: 1,
          entries: action === "clear" ? [] : await legacyActivity(bucket),
          clearedAt: 0,
        };
    const beforeCount = journal.entries.length;
    journal.entries = journal.entries.filter((row) =>
      isFreshActivity(row, now),
    );
    const expiredRemoved = journal.entries.length !== beforeCount;
    if (action === "read" && previous) {
      if (journal.diagnosticsVersion && !expiredRemoved) return journal.entries;
      if (!journal.diagnosticsVersion) {
        await upgradeLog(bucket, journal.entries);
        journal.diagnosticsVersion = 1;
      }
    }
    if (action === "clear") {
      journal.diagnosticsVersion = 1;
      journal.clearedAt = Math.max(clearTime, journal.clearedAt);
      journal.entries = journal.entries.filter(
        (row) => (row.done ?? row.started) > journal.clearedAt,
      );
    } else if (action !== "read") {
      if ((action.done ?? action.started) <= journal.clearedAt)
        return journal.entries;
      journal.entries = journal.entries.filter((row) => row.id !== action.id);
      if (isFreshActivity(action, now)) {
        journal.entries.push(action);
      }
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

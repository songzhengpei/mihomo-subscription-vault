import {
  Scalar,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  type Pair,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import type { ManagedGroupSpec, Plan } from "./planner";
import { isManagedNamespaceGroupName } from "./policy";

type YamlDocument = ReturnType<typeof parseDocument>;

export class YamlPatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YamlPatchError";
  }
}

export class PlanBlockedError extends Error {
  constructor(public readonly failClosedEdges: readonly string[]) {
    super(
      `方案处于 fail-closed（${failClosedEdges.join(", ") || "unknown"}），拒绝渲染 main.generated.yaml。`,
    );
    this.name = "PlanBlockedError";
  }
}

export type GroupDiffStatus = "added" | "removed" | "changed" | "unchanged";

export interface GroupFieldDiff {
  field: string;
  before: unknown;
  after: unknown;
}

export interface GroupDiffEntry {
  name: string;
  status: GroupDiffStatus;
  fields: GroupFieldDiff[];
}

export interface UseReorderDiff {
  group: string;
  before: string[];
  after: string[];
  changed: boolean;
}

export interface ManagedGroupDiff {
  groups: GroupDiffEntry[];
  useReorders: UseReorderDiff[];
  hasChanges: boolean;
}

export interface PatchResult {
  yaml: string;
  /** True only when a managed group or declared use order changed semantically. */
  changed: boolean;
  diff: ManagedGroupDiff;
  warnings: string[];
}

const GROUP_FIELD_ORDER = [
  "name",
  "type",
  "hidden",
  "proxies",
  "use",
  "filter",
  "tolerance",
  "url",
  "interval",
  "timeout",
  "lazy",
] as const;

const GROUP_FIELD_SET = new Set<string>(GROUP_FIELD_ORDER);

/**
 * The three outer select groups are the only human-facing roots.  These are
 * template-owned presentation/routing knobs that the builder does not manage;
 * keeping them avoids stripping the operator's client-side preferences on
 * every run.  They must never be preserved on generated (hidden) groups.
 */
const PRESERVED_OUTER_FIELDS = [
  "icon",
  "exclude-type",
  "disable-udp",
  "interface-name",
  "routing-mark",
] as const;

/**
 * Applies a validated Plan to the authoritative local main.source.yaml through
 * yaml's Document AST. Only these groups are touched:
 *   - the three managed outer Edge groups;
 *   - the reserved E01/E02/E03 hidden-group namespace (stale names removed);
 *   - `use:` order of groups explicitly listed in plan.managed.reorderUse.
 * All other document nodes (comments, DNS, hosts, rules, &airportPrivateDNS
 * anchors/aliases) stay untouched as live AST node objects.
 *
 * Rendering is byte-idempotent: patching its own output with the same plan
 * returns the identical string.
 */
export function patchMainYaml(sourceYaml: string, plan: Plan): PatchResult {
  if (plan.status === "blocked") {
    throw new PlanBlockedError(plan.guard.failClosedEdges);
  }
  const desiredOrder: string[] = [];
  const desiredByName = new Map<string, ManagedGroupSpec>();
  for (const group of plan.groups) {
    if (desiredByName.has(group.name)) {
      throw new YamlPatchError(`plan.groups 中存在重复策略组名：${group.name}`);
    }
    desiredByName.set(group.name, group);
    desiredOrder.push(group.name);
  }

  const doc = parseDocument(sourceYaml, { uniqueKeys: true });
  if (doc.errors.length > 0) {
    throw new YamlPatchError(
      `main.source.yaml YAML 解析失败：${doc.errors[0]?.message ?? "未知错误"}`,
    );
  }
  const groupsNode = doc.get("proxy-groups", true);
  if (!isSeq(groupsNode)) {
    throw new YamlPatchError(
      "main.source.yaml 缺少 proxy-groups 序列，无法进行托管补丁",
    );
  }

  // Snapshot for the managed-group diff before any AST mutation. Plain JS
  // copies are independent of the yaml nodes we are about to edit.
  const beforeGroups = snapshotGroups(groupsNode, doc);
  const warnings: string[] = [];

  // -------------------------------------------------------------------------
  // Rebuild managed groups in place; leave every other group node untouched.
  // -------------------------------------------------------------------------
  const handled = new Set<string>();
  const nextItems: Array<unknown> = [];
  for (const item of groupsNode.items) {
    const name = isMap(item) ? groupName(item) : undefined;
    if (name === undefined) {
      nextItems.push(item);
      continue;
    }
    const desired = desiredByName.get(name);
    if (desired) {
      reconcileGroupMap(doc, item as YAMLMap, desired, plan);
      handled.add(name);
      nextItems.push(item);
    } else if (isManagedNamespaceName(name, plan)) {
      // Previously generated hidden group that the new plan no longer emits.
      continue;
    } else {
      nextItems.push(item);
    }
  }
  groupsNode.items = nextItems as typeof groupsNode.items;

  // Append groups that do not exist yet, in deterministic plan order.
  for (const name of desiredOrder) {
    if (handled.has(name)) continue;
    const spec = desiredByName.get(name);
    if (!spec) continue;
    const map = doc.createNode({}) as YAMLMap;
    reconcileGroupMap(doc, map, spec, plan);
    groupsNode.items.push(map);
    handled.add(name);
  }

  // -------------------------------------------------------------------------
  // Controlled `use:` order correction — only explicitly listed groups.
  // -------------------------------------------------------------------------
  const providerNames = plan.providers.order.map(
    (provider) => plan.providers.names[provider],
  );
  for (const groupNameValue of plan.managed.reorderUse) {
    const group = findGroup(groupsNode, groupNameValue);
    if (!group) {
      warnings.push(`managed.reorderUse 指定的策略组不存在：${groupNameValue}`);
      continue;
    }
    const useNode = group.get("use", true);
    if (!isSeq(useNode)) {
      warnings.push(
        `managed.reorderUse 指定的策略组没有可重排的 use 列表：${groupNameValue}`,
      );
      continue;
    }
    reorderProviderNodes(useNode, providerNames);
  }

  // -------------------------------------------------------------------------
  // Diff (managed groups + explicit use reorder only)
  // -------------------------------------------------------------------------
  const afterGroups = snapshotGroups(groupsNode, doc);
  const desiredSet = new Set(desiredOrder);
  const diff = buildDiff(
    beforeGroups,
    afterGroups,
    desiredOrder,
    desiredSet,
    plan,
  );
  const yaml = doc.toString({ lineWidth: 0 });
  return { yaml, changed: diff.hasChanges, diff, warnings };
}

/** Convenience wrapper when only the rendered text is needed. */
export function renderMainYaml(sourceYaml: string, plan: Plan): string {
  return patchMainYaml(sourceYaml, plan).yaml;
}

function groupName(map: YAMLMap): string | undefined {
  const value = map.get("name", true);
  return isScalar(value) && typeof value.value === "string"
    ? value.value
    : undefined;
}

function findGroup(seq: YAMLSeq, name: string): YAMLMap | undefined {
  for (const item of seq.items) {
    if (isMap(item) && groupName(item) === name) return item;
  }
  return undefined;
}

function isManagedNamespaceName(name: string, plan: Plan): boolean {
  for (const prefix of plan.managed.hiddenPrefixes) {
    if (isManagedNamespaceGroupName(name, prefix)) return true;
  }
  return false;
}

function fieldEntries(spec: ManagedGroupSpec): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = [
    ["name", spec.name],
    ["type", spec.type],
  ];
  if (spec.hidden === true) entries.push(["hidden", true]);
  if (spec.proxies !== undefined) entries.push(["proxies", [...spec.proxies]]);
  if (spec.use !== undefined) entries.push(["use", [...spec.use]]);
  if (spec.filter !== undefined) entries.push(["filter", spec.filter]);
  if (spec.tolerance !== undefined) entries.push(["tolerance", spec.tolerance]);
  if (spec.url !== undefined) entries.push(["url", spec.url]);
  if (spec.interval !== undefined) entries.push(["interval", spec.interval]);
  if (spec.timeout !== undefined) entries.push(["timeout", spec.timeout]);
  if (spec.lazy !== undefined) entries.push(["lazy", spec.lazy]);
  return entries;
}

function copyTrivia(from: unknown, to: object): void {
  if (from === null || typeof from !== "object") return;
  const source = from as {
    comment?: string | null;
    commentBefore?: string | null;
    spaceBefore?: boolean;
  };
  const target = to as {
    comment?: string | null;
    commentBefore?: string | null;
    spaceBefore?: boolean;
  };
  if ("comment" in source) target.comment = source.comment;
  if ("commentBefore" in source) target.commentBefore = source.commentBefore;
  if ("spaceBefore" in source) target.spaceBefore = source.spaceBefore;
}

/** Reuse existing scalar nodes when their value is unchanged, so comments stick. */
function reconcileScalar(
  doc: YamlDocument,
  oldValue: unknown,
  value: unknown,
  key: string,
) {
  if (isScalar(oldValue) && oldValue.value === value) return oldValue;
  const node = doc.createNode(value);
  if (isScalar(node) && (key === "filter" || key === "url")) {
    // Regexes / URLs may contain '#' or ':' which are unsafe in plain scalars.
    node.type = Scalar.QUOTE_DOUBLE;
  }
  copyTrivia(oldValue, node);
  return node;
}

function reconcileSeq(
  doc: YamlDocument,
  oldValue: unknown,
  values: readonly string[],
  key: string,
) {
  if (isSeq(oldValue)) {
    // Keep reusable scalar nodes (and their comments) for values that remain.
    const remaining = [...oldValue.items];
    const next: unknown[] = [];
    for (const value of values) {
      const index = remaining.findIndex(
        (item) => isScalar(item) && item.value === value,
      );
      if (index >= 0) {
        next.push(remaining[index]);
        remaining.splice(index, 1);
      } else {
        next.push(doc.createNode(value));
      }
    }
    oldValue.items = next as typeof oldValue.items;
    return oldValue;
  }
  const seq = doc.createNode([...values]) as YAMLSeq;
  if (key === "use") seq.flow = true;
  copyTrivia(oldValue, seq);
  return seq;
}

function reconcileValue(
  doc: YamlDocument,
  oldValue: unknown,
  value: unknown,
  key: string,
): unknown {
  if (Array.isArray(value)) {
    return reconcileSeq(doc, oldValue, value as string[], key);
  }
  return reconcileScalar(doc, oldValue, value, key);
}

function reconcileGroupMap(
  doc: YamlDocument,
  map: YAMLMap,
  spec: ManagedGroupSpec,
  plan: Plan,
): void {
  const entries = fieldEntries(spec);
  const oldPairs = new Map<string, Pair>();
  for (const pair of map.items) {
    const key =
      isScalar(pair.key) && typeof pair.key.value === "string"
        ? pair.key.value
        : undefined;
    if (key !== undefined && !oldPairs.has(key)) oldPairs.set(key, pair);
  }
  const nextItems: Pair[] = [];
  for (const [key, value] of entries) {
    const oldPair = oldPairs.get(key);
    if (oldPair) {
      oldPairs.delete(key);
      oldPair.value = reconcileValue(
        doc,
        oldPair.value,
        value,
        key,
      ) as Pair["value"];
      nextItems.push(oldPair);
    } else {
      const pair = doc.createPair(key, value);
      if (key === "use" && isSeq(pair.value)) pair.value.flow = true;
      if ((key === "filter" || key === "url") && isScalar(pair.value)) {
        pair.value.type = Scalar.QUOTE_DOUBLE;
      }
      nextItems.push(pair);
    }
  }
  // Only the three human-facing outer selects keep a small allowlist of
  // template-owned fields.  Everything else is rebuilt from the declared
  // definition: in particular stale url/interval/timeout/tolerance/lazy/filter
  // (and old `use` on Edge 02/03) must not survive a structural rewrite.
  const outerNames = new Set(Object.values(plan.managed.groups));
  if (plan.managed.udpGroup) outerNames.add(plan.managed.udpGroup);
  if (outerNames.has(spec.name)) {
    const preservedKeys: string[] = [...PRESERVED_OUTER_FIELDS];
    if (spec.name === plan.managed.groups.edge01) {
      preservedKeys.push("exclude-filter");
    }
    for (const key of preservedKeys) {
      const oldPair = oldPairs.get(key);
      if (!oldPair) continue;
      oldPairs.delete(key);
      nextItems.push(oldPair);
    }
  }
  map.items = nextItems;
}

function reorderProviderNodes(
  useSeq: YAMLSeq,
  providerNames: readonly string[],
): void {
  const canonicalIndex = new Map(
    providerNames.map((name, index) => [name, index]),
  );
  const items = [...useSeq.items];
  const providerItems: Array<{ item: unknown; index: number }> = [];
  for (const item of items) {
    if (isScalar(item) && typeof item.value === "string") {
      const index = canonicalIndex.get(item.value);
      if (index !== undefined) providerItems.push({ item, index });
    }
  }
  if (providerItems.length < 2) return;
  providerItems.sort((a, b) => a.index - b.index);
  let nextProvider = 0;
  useSeq.items = items.map((item) => {
    if (
      isScalar(item) &&
      typeof item.value === "string" &&
      canonicalIndex.has(item.value)
    ) {
      return providerItems[nextProvider++]?.item ?? item;
    }
    return item;
  }) as typeof useSeq.items;
}

function snapshotGroups(
  seq: YAMLSeq,
  doc: YamlDocument,
): Map<string, Record<string, unknown>> {
  const result = new Map<string, Record<string, unknown>>();
  for (const item of seq.items) {
    if (!isMap(item)) continue;
    const name = groupName(item);
    if (name === undefined) continue;
    if (result.has(name)) {
      throw new YamlPatchError(`proxy-groups 中存在重复组名：${name}`);
    }
    let value: unknown;
    try {
      value = item.toJS(doc);
    } catch (error) {
      throw new YamlPatchError(
        `proxy-groups 的 ${name} 无法转换为普通对象：${error instanceof Error ? error.message : "未知错误"}`,
      );
    }
    if (value === null || typeof value !== "object" || Array.isArray(value))
      continue;
    const plain: Record<string, unknown> = {};
    for (const [key, fieldValue] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (fieldValue !== undefined) plain[key] = fieldValue;
    }
    result.set(name, plain);
  }
  return result;
}

function stableValue(value: unknown): string {
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function diffFields(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): GroupFieldDiff[] {
  const keys = new Set<string>();
  for (const key of Object.keys(before ?? {}))
    if (key !== "name") keys.add(key);
  for (const key of Object.keys(after ?? {})) if (key !== "name") keys.add(key);
  const ordered = [
    ...GROUP_FIELD_ORDER.filter((key) => key !== "name" && keys.has(key)),
    ...[...keys].filter((key) => !GROUP_FIELD_SET.has(key)).sort(),
  ];
  const fields: GroupFieldDiff[] = [];
  for (const field of ordered) {
    const beforeValue =
      before !== undefined && field in before ? before[field] : null;
    const afterValue =
      after !== undefined && field in after ? after[field] : null;
    if (stableValue(beforeValue) !== stableValue(afterValue)) {
      fields.push({ field, before: beforeValue, after: afterValue });
    }
  }
  return fields;
}

function sameStringArray(a: unknown, b: unknown): a is string[] {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  return (
    a.length === b.length &&
    a.every((value, index) => typeof value === "string" && value === b[index])
  );
}

function buildDiff(
  before: ReadonlyMap<string, Record<string, unknown>>,
  after: ReadonlyMap<string, Record<string, unknown>>,
  desiredOrder: readonly string[],
  desiredSet: ReadonlySet<string>,
  plan: Plan,
): ManagedGroupDiff {
  const groups: GroupDiffEntry[] = [];
  const pushEntry = (name: string): void => {
    const beforeGroup = before.get(name);
    const afterGroup = after.get(name);
    if (!beforeGroup && !afterGroup) return;
    let status: GroupDiffStatus;
    let fields: GroupFieldDiff[];
    if (!beforeGroup) {
      status = "added";
      fields = diffFields(undefined, afterGroup);
    } else if (!afterGroup) {
      status = "removed";
      fields = diffFields(beforeGroup, undefined);
    } else {
      fields = diffFields(beforeGroup, afterGroup);
      status = fields.length > 0 ? "changed" : "unchanged";
    }
    groups.push({ name, status, fields });
  };
  for (const name of desiredOrder) pushEntry(name);
  for (const name of before.keys()) {
    if (desiredSet.has(name)) continue;
    if (isManagedNamespaceName(name, plan)) pushEntry(name);
  }

  const useReorders: UseReorderDiff[] = [];
  for (const name of plan.managed.reorderUse) {
    const beforeGroup = before.get(name);
    const afterGroup = after.get(name);
    if (!beforeGroup || !afterGroup) continue;
    const beforeUse = beforeGroup.use;
    const afterUse = afterGroup.use;
    if (!Array.isArray(beforeUse) || !Array.isArray(afterUse)) continue;
    if (!beforeUse.every((value) => typeof value === "string")) continue;
    if (!afterUse.every((value) => typeof value === "string")) continue;
    useReorders.push({
      group: name,
      before: [...beforeUse],
      after: [...afterUse],
      changed: !sameStringArray(beforeUse, afterUse),
    });
  }

  const hasChanges =
    groups.some((group) => group.status !== "unchanged") ||
    useReorders.some((entry) => entry.changed);
  return { groups, useReorders, hasChanges };
}

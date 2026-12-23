import type {
  DiscoveredSession,
  DiscoveryGroup,
  DiscoverySessionsListResult,
} from "@maiaos/sdk";

import type { ExecutorKind } from "../creation/index.js";

/**
 * What a person can do with one discovered session: adopt it (`ready`),
 * adopt it after attesting that it ended elsewhere (`attest`, Codex keeps no
 * liveness evidence), nothing while it runs elsewhere (`live`), nothing
 * until its repository is a Project (`no-project`), or nothing because Maia
 * already adopted it (`adopted`).
 */
export type Adoptability =
  "adopted" | "attest" | "live" | "no-project" | "ready";

export type DiscoveredRow = {
  readonly adoptability: Adoptability;
  readonly adoptedSessionId?: string;
  readonly executor: ExecutorKind;
  /** `<executor>:<native ID>`, unique within one scan. */
  readonly key: string;
  readonly lastActivityAt: string;
  readonly liveness: DiscoveredSession["liveness"];
  readonly nativeId: string;
  readonly orphaned: boolean;
  /** Present when the scan asked for content fields. */
  readonly title?: string;
};

/** A repository (or a directory outside Git) the scan proposes as a Project. */
export type ProposedProject = {
  readonly branch?: string;
  readonly counts: {
    readonly ended: number;
    readonly live: number;
    readonly orphaned: number;
    readonly unknown: number;
  };
  readonly key: string;
  readonly kind: DiscoveryGroup["kind"];
  readonly name: string;
  readonly path?: string;
  readonly registeredProjectId?: string;
  /** Sessions the Node counted, which may exceed the listed ones. */
  readonly sessionCount: number;
  readonly sessions: readonly DiscoveredRow[];
};

export type DiscoveryView = {
  readonly includesContent: boolean;
  /** The Node has more sessions or groups than this page lists. */
  readonly more: boolean;
  readonly projects: readonly ProposedProject[];
  readonly sourceErrors: DiscoverySessionsListResult["sourceErrors"];
  readonly summary: DiscoverySessionsListResult["summary"];
};

const groupKey = (group: DiscoveryGroup): string =>
  group.repository === undefined
    ? `${group.kind}:${group.cwd ?? ""}`
    : `repository:${group.repository.gitCommonDirectory}`;

/** The Node groups sessions by these same keys. */
const itemKey = (item: DiscoveredSession): string => {
  if (item.repository !== undefined)
    return `repository:${item.repository.gitCommonDirectory}`;
  return `${item.orphaned ? "orphaned" : "directory"}:${item.cwd}`;
};

const baseName = (path: string): string =>
  path.split("/").findLast((part) => part !== "") ?? path;

const adoptability = (
  item: DiscoveredSession,
  registered: boolean,
): Adoptability => {
  if (item.adoptedSessionId !== undefined) return "adopted";
  if (item.liveness === "live") return "live";
  if (!registered) return "no-project";
  return item.liveness === "unknown" ? "attest" : "ready";
};

const row = (item: DiscoveredSession, registered: boolean): DiscoveredRow => ({
  adoptability: adoptability(item, registered),
  ...(item.adoptedSessionId === undefined
    ? {}
    : { adoptedSessionId: item.adoptedSessionId }),
  executor: item.executor,
  key: `${item.executor}:${item.nativeId}`,
  lastActivityAt: item.lastActivityAt,
  liveness: item.liveness,
  nativeId: item.nativeId,
  orphaned: item.orphaned,
  ...(item.content?.title === undefined ? {} : { title: item.content.title }),
});

const proposed = (
  group: DiscoveryGroup,
  items: readonly DiscoveredSession[],
): ProposedProject => {
  const registered = group.registeredProjectId !== undefined;
  const sessions = items.map((item) => row(item, registered));
  const path = group.repository?.rootPath ?? group.cwd;
  return {
    ...(group.repository?.branch === undefined
      ? {}
      : { branch: group.repository.branch }),
    counts: {
      ended: items.filter((item) => item.liveness === "ended").length,
      live: items.filter((item) => item.liveness === "live").length,
      orphaned: items.filter((item) => item.orphaned).length,
      unknown: items.filter((item) => item.liveness === "unknown").length,
    },
    key: groupKey(group),
    kind: group.kind,
    name: path === undefined ? "Unknown directory" : baseName(path),
    ...(path === undefined ? {} : { path }),
    ...(group.registeredProjectId === undefined
      ? {}
      : { registeredProjectId: group.registeredProjectId }),
    sessionCount: group.sessionCount,
    sessions,
  };
};

/** Groups the listed sessions under the Node's repository groups. */
export const projectDiscovery = (
  result: DiscoverySessionsListResult,
): DiscoveryView => ({
  includesContent: result.includesContentFields,
  more: result.nextCursor !== undefined || result.groupsTruncated,
  projects: result.groups.map((group) =>
    proposed(
      group,
      result.items.filter((item) => itemKey(item) === groupKey(group)),
    ),
  ),
  sourceErrors: result.sourceErrors,
  summary: result.summary,
});

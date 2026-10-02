import { basename, dirname } from "node:path";

import {
  type DiscoveredSession,
  type DiscoveryGroup,
  type DiscoverySessionsListResult,
  MAX_DISCOVERY_GROUPS,
} from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";

import type { SessionLocation } from "../sources/index.js";
import { type MaiaKnowledge, nativeKey } from "../storage/index.js";

import {
  type Candidate,
  mergeCandidates,
  type MergeInputs,
} from "./candidates.js";

type SourceError = DiscoverySessionsListResult["sourceErrors"][number];

/** Everything one scan read, before merging. */
export type ScanInputs = MergeInputs & {
  readonly errors: readonly SourceError[];
  readonly since: number;
};

type Located = Candidate & { readonly location: SessionLocation };

const iso = (milliseconds: number): string =>
  new Date(milliseconds).toISOString();

const keyOf = (candidate: Candidate) =>
  nativeKey(candidate.executor, candidate.nativeId);

/** Newest first; equal times by identity, so pages never overlap. */
const order = (left: Candidate, right: Candidate): number => {
  if (left.lastActivity !== right.lastActivity)
    return right.lastActivity - left.lastActivity;
  const leftKey = keyOf(left);
  const rightKey = keyOf(right);
  if (leftKey === rightKey) return 0;
  return leftKey < rightKey ? -1 : 1;
};

const cursorSchema = Schema.fromJsonString(
  Schema.Tuple([Schema.Number, Schema.String]),
);

const encodeCursor = (candidate: Candidate): string =>
  Buffer.from(
    JSON.stringify([candidate.lastActivity, keyOf(candidate)]),
  ).toString("base64url");

const afterCursor = <TCandidate extends Candidate>(
  sorted: readonly TCandidate[],
  cursor: string | undefined,
): readonly TCandidate[] => {
  if (cursor === undefined) return sorted;
  const decoded = Schema.decodeUnknownOption(cursorSchema)(
    Buffer.from(cursor, "base64url").toString("utf8"),
  );
  if (Option.isNone(decoded)) return [];
  const [lastActivity, key] = decoded.value;
  return sorted.filter(
    (candidate) =>
      candidate.lastActivity < lastActivity ||
      (candidate.lastActivity === lastActivity && keyOf(candidate) > key),
  );
};

const projectItem = (
  candidate: Located,
  knowledge: MaiaKnowledge,
): DiscoveredSession => {
  const adoptedSessionId = knowledge.adoptions.get(keyOf(candidate));
  const { orphaned, repository } = candidate.location;
  return {
    ...(adoptedSessionId === undefined ? {} : { adoptedSessionId }),
    ...(candidate.content === undefined ? {} : { content: candidate.content }),
    ...(candidate.createdAt === undefined
      ? {}
      : { createdAt: iso(candidate.createdAt) }),
    cwd: candidate.cwd,
    executor: candidate.executor,
    lastActivityAt: iso(candidate.lastActivity),
    liveness: candidate.liveness,
    livenessEvidence: candidate.livenessEvidence,
    ...(candidate.model === undefined ? {} : { model: candidate.model }),
    nativeId: candidate.nativeId,
    orphaned,
    ...(repository === undefined ? {} : { repository }),
    sources: candidate.sources,
    ...(candidate.t3 === undefined ? {} : { t3: candidate.t3 }),
  };
};

const groupKey = ({ cwd, location }: Located): string => {
  if (location.repository !== undefined)
    return `repository:${location.repository.gitCommonDirectory}`;
  return location.orphaned ? `orphaned:${cwd}` : `directory:${cwd}`;
};

/** A main repository's root is the parent of its `.git` common directory. */
const groupRepository = (repository: SessionLocation["repository"]) =>
  repository === undefined
    ? undefined
    : {
        gitCommonDirectory: repository.gitCommonDirectory,
        rootPath:
          basename(repository.gitCommonDirectory) === ".git"
            ? dirname(repository.gitCommonDirectory)
            : repository.rootPath,
      };

const groupKind = (location: SessionLocation): DiscoveryGroup["kind"] => {
  if (location.repository !== undefined) return "repository";
  return location.orphaned ? "orphaned" : "directory";
};

const makeGroup = (
  newest: Located,
  sessionCount: number,
  knowledge: MaiaKnowledge,
): DiscoveryGroup => {
  const repository = groupRepository(newest.location.repository);
  const projectId =
    repository === undefined
      ? undefined
      : knowledge.projectsByCommonDirectory.get(repository.gitCommonDirectory);
  return {
    ...(repository === undefined ? { cwd: newest.cwd } : {}),
    kind: groupKind(newest.location),
    lastActivityAt: iso(newest.lastActivity),
    ...(projectId === undefined ? {} : { registeredProjectId: projectId }),
    ...(repository === undefined ? {} : { repository }),
    sessionCount,
  };
};

/** Groups by Git common directory, so linked worktrees join their repository. */
const groupsOf = (located: readonly Located[], knowledge: MaiaKnowledge) => {
  const members = new Map<string, Located[]>();
  located.forEach((candidate) => {
    const key = groupKey(candidate);
    members.set(key, [...(members.get(key) ?? []), candidate]);
  });
  const groups = [...members.values()].flatMap(([newest, ...rest]) =>
    newest === undefined ? [] : [makeGroup(newest, rest.length + 1, knowledge)],
  );
  return {
    groups: groups.slice(0, MAX_DISCOVERY_GROUPS),
    groupsTruncated: groups.length > MAX_DISCOVERY_GROUPS,
  };
};

const summaryOf = (
  located: readonly Located[],
  excluded: DiscoverySessionsListResult["summary"]["excluded"],
): DiscoverySessionsListResult["summary"] => {
  const count = (source: "claude" | "codex" | "t3") =>
    located.filter((candidate) => candidate.sources.includes(source)).length;
  return {
    bySource: {
      claude: count("claude"),
      codex: count("codex"),
      t3: count("t3"),
    },
    excluded,
    inSeveralSources: located.filter(
      (candidate) => candidate.sources.length > 1,
    ).length,
    orphaned: located.filter((candidate) => candidate.location.orphaned).length,
    total: located.length,
  };
};

const pageOf = (located: readonly Located[], inputs: ScanInputs) => {
  const after = afterCursor(located, inputs.parameters.cursor);
  const items = after.slice(0, inputs.parameters.limit);
  const last = items.at(-1);
  return {
    items: items.map((item) => projectItem(item, inputs.knowledge)),
    ...(after.length > items.length && last !== undefined
      ? { nextCursor: encodeCursor(last) }
      : {}),
  };
};

/** Merges, dedupes on (executor, native ID), groups, and cuts one page. */
export const assembleScan = (
  vendor: readonly Candidate[],
  inputs: ScanInputs,
  locate: (cwd: string) => Effect.Effect<SessionLocation>,
): Effect.Effect<DiscoverySessionsListResult> => {
  const merged = mergeCandidates(vendor, inputs);
  return Effect.forEach(
    merged.candidates.toSorted(order),
    (candidate) =>
      locate(candidate.cwd).pipe(
        Effect.map((location): Located => ({ ...candidate, location })),
      ),
    { concurrency: 8 },
  ).pipe(
    Effect.map((located) => ({
      ...groupsOf(located, inputs.knowledge),
      includesContentFields: inputs.parameters.includeContentFields === true,
      method: "discovery.sessions.list" as const,
      ...pageOf(located, inputs),
      since: iso(inputs.since),
      sourceErrors: inputs.errors,
      sources: inputs.parameters.sources,
      summary: summaryOf(located, merged.excluded),
    })),
  );
};

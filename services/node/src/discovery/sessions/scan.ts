import { basename, dirname } from "node:path";

import {
  type DiscoveredSession,
  type DiscoveryGroup,
  type DiscoverySessionsListResult,
  MAX_DISCOVERY_GROUPS,
} from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";

import {
  comparePositions,
  follows,
  type Position,
  type SessionLocation,
} from "../sources/index.js";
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
  /** Stores whose window held more sessions than one listing keeps, with where each resumes. */
  readonly truncated: readonly {
    readonly resumeAfter: Position;
    readonly source: DiscoverySessionsListResult["sources"][number];
  }[];
};

type Located = Candidate & { readonly location: SessionLocation };

const iso = (milliseconds: number): string =>
  new Date(milliseconds).toISOString();

const keyOf = (candidate: Candidate) =>
  nativeKey(candidate.executor, candidate.nativeId);

/** Names a native ID in the order a cursor and the vendor listings share. */
export const listingKey =
  (executor: Candidate["executor"]) =>
  (nativeId: string): string =>
    nativeKey(executor, nativeId);

const positionOf = (candidate: Candidate): Position => ({
  key: keyOf(candidate),
  time: candidate.lastActivity,
});

/** Newest first; equal times by identity, so pages never overlap. */
const order = (left: Candidate, right: Candidate): number =>
  comparePositions(positionOf(left), positionOf(right));

const cursorSchema = Schema.fromJsonString(
  Schema.Tuple([Schema.Number, Schema.String]),
);

const encodeCursor = ({ key, time }: Position): string =>
  Buffer.from(JSON.stringify([time, key])).toString("base64url");

const decodeCursor = (cursor: string) =>
  Schema.decodeUnknownOption(cursorSchema)(
    Buffer.from(cursor, "base64url").toString("utf8"),
  );

/** The position a cursor continues after; vendor listings skip everything up to it. */
export const cursorPosition = (
  cursor: string | undefined,
): Position | undefined => {
  if (cursor === undefined) return undefined;
  const decoded = decodeCursor(cursor);
  return Option.isSome(decoded)
    ? { key: decoded.value[1], time: decoded.value[0] }
    : undefined;
};

const afterCursor = <TCandidate extends Candidate>(
  sorted: readonly TCandidate[],
  cursor: string | undefined,
): readonly TCandidate[] => {
  if (cursor === undefined) return sorted;
  const position = cursorPosition(cursor);
  if (position === undefined) return [];
  return sorted.filter((candidate) =>
    follows(position, candidate.lastActivity, keyOf(candidate)),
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
    observed: candidate.observed,
    orphaned,
    ...(repository === undefined ? {} : { repository }),
    sources: candidate.sources,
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
  const count = (source: "claude" | "codex") =>
    located.filter((candidate) => candidate.sources.includes(source)).length;
  return {
    bySource: {
      claude: count("claude"),
      codex: count("codex"),
    },
    excluded,
    orphaned: located.filter((candidate) => candidate.location.orphaned).length,
    total: located.length,
  };
};

/**
 * Every session up to this position came complete from each store: the
 * earliest place a truncated store resumes after. Later sessions wait for the
 * next page.
 */
const horizonOf = (truncated: ScanInputs["truncated"]): Position | undefined =>
  truncated
    .map(({ resumeAfter }) => resumeAfter)
    .toSorted(comparePositions)
    .at(0);

/**
 * A horizon the walk can continue from: it lies past the request's own
 * position and is a real place in the order. The end marker of a listing that
 * ran out of reads before it reached the window (time 0) and a horizon at or
 * before the request's cursor end the walk, so a cursor never points at itself.
 */
const resumable = (
  horizon: Position | undefined,
  after: Position | undefined,
): horizon is Position =>
  horizon !== undefined &&
  horizon.time > 0 &&
  follows(after, horizon.time, horizon.key);

/** The page's last session while more follow; else the horizon, where a truncated listing resumes. */
const nextCursorOf = (
  last: Located | undefined,
  horizon: Position | undefined,
  after: Position | undefined,
): string | undefined => {
  if (last !== undefined) return encodeCursor(positionOf(last));
  return resumable(horizon, after) ? encodeCursor(horizon) : undefined;
};

const pageOf = (
  located: readonly Located[],
  inputs: ScanInputs,
  horizon: Position | undefined,
) => {
  const after = afterCursor(located, inputs.parameters.cursor);
  const items = after.slice(0, inputs.parameters.limit);
  const last = items.at(-1);
  const nextCursor = nextCursorOf(
    last !== undefined && after.length > items.length ? last : undefined,
    horizon,
    cursorPosition(inputs.parameters.cursor),
  );
  return {
    items: items.map((item) => projectItem(item, inputs.knowledge)),
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
};

const locateAll = (
  candidates: readonly Candidate[],
  locate: (cwd: string) => Effect.Effect<SessionLocation>,
) =>
  Effect.forEach(
    candidates.toSorted(order),
    (candidate) =>
      locate(candidate.cwd).pipe(
        Effect.map((location): Located => ({ ...candidate, location })),
      ),
    { concurrency: 8 },
  );

/** Merges, dedupes on (executor, native ID), groups, and cuts one page. */
export const assembleScan = (
  vendor: readonly Candidate[],
  inputs: ScanInputs,
  locate: (cwd: string) => Effect.Effect<SessionLocation>,
): Effect.Effect<DiscoverySessionsListResult> => {
  const merged = mergeCandidates(vendor, inputs);
  const horizon = horizonOf(inputs.truncated);
  const complete = merged.candidates.filter(
    (candidate) =>
      horizon === undefined ||
      !follows(horizon, candidate.lastActivity, keyOf(candidate)),
  );
  return locateAll(complete, locate).pipe(
    Effect.map((located) => ({
      ...groupsOf(located, inputs.knowledge),
      includesContentFields: inputs.parameters.includeContentFields === true,
      method: "discovery.sessions.list" as const,
      ...pageOf(located, inputs, horizon),
      since: iso(inputs.since),
      sourceErrors: inputs.errors,
      sources: inputs.parameters.sources,
      summary: summaryOf(located, merged.excluded),
      truncatedSources: inputs.truncated.map(({ source }) => source),
    })),
  );
};

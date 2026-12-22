import type { SDKSessionInfo } from "@anthropic-ai/claude-agent-sdk";
import type {
  DiscoveredSession,
  DiscoverySessionsListParameters,
  DiscoverySessionsListResult,
} from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";

import type {
  ClaudeLiveSessions,
  CodexThread,
  CodexThreadListing,
} from "../sources/index.js";
import { type MaiaKnowledge, nativeKey } from "../storage/index.js";

import {
  type Observation,
  type Observed,
  observedClaude,
  observedCodex,
} from "./observed/index.js";

type Source = DiscoverySessionsListParameters["sources"][number];
type Liveness = Pick<DiscoveredSession, "liveness" | "livenessEvidence">;

/** One native session before location, paging and projection. */
export type Candidate = Liveness & {
  readonly content?: DiscoveredSession["content"];
  readonly createdAt?: number;
  readonly cwd: string;
  readonly executor: DiscoveredSession["executor"];
  readonly lastActivity: number;
  readonly model?: string;
  readonly nativeId: string;
  /** What a live process shows, apart from `liveness`. */
  readonly observed: Observed;
  readonly sources: readonly Source[];
};

/** How one listing turns vendor records into candidates. */
export type CandidateScope = {
  readonly includeContent: boolean;
  readonly now: number;
  readonly observation?: Observation;
  readonly sources: readonly Source[];
};

const CONTENT_CHARACTERS = 512;
/** Activity this recent leaves a session's state open. */
const QUIET_MILLISECONDS = 2 * 60 * 1000;

const clip = (value: string | undefined) =>
  value === undefined || value.length === 0
    ? undefined
    : value.slice(0, CONTENT_CHARACTERS);

const contentOf = (fields: {
  readonly firstPrompt?: string;
  readonly preview?: string;
  readonly title?: string;
}): DiscoveredSession["content"] => {
  const firstPrompt = clip(fields.firstPrompt);
  const preview = clip(fields.preview);
  const title = clip(fields.title);
  return {
    ...(firstPrompt === undefined ? {} : { firstPrompt }),
    ...(preview === undefined ? {} : { preview }),
    ...(title === undefined ? {} : { title }),
  };
};

const quietOr = (
  lastActivity: number,
  now: number,
  quiet: Liveness,
): Liveness =>
  now - lastActivity < QUIET_MILLISECONDS
    ? { liveness: "unknown", livenessEvidence: "recent-activity" }
    : quiet;

const claudeContent = (session: SDKSessionInfo) =>
  contentOf({
    ...(session.firstPrompt === undefined
      ? {}
      : { firstPrompt: session.firstPrompt }),
    ...(session.customTitle === undefined
      ? {}
      : { title: session.customTitle }),
  });

/**
 * A Claude session is live while its pid record exists; without complete
 * records Maia has no evidence either way.
 */
const claudeLiveness = (
  session: SDKSessionInfo,
  scope: CandidateScope & { readonly liveness?: ClaudeLiveSessions },
): Liveness => {
  if (scope.liveness?.live.has(session.sessionId) === true)
    return { liveness: "live", livenessEvidence: "pid-record" };
  return quietOr(
    session.lastModified,
    scope.now,
    scope.liveness?.complete === true
      ? { liveness: "ended", livenessEvidence: "no-pid-record" }
      : { liveness: "unknown", livenessEvidence: "no-process-evidence" },
  );
};

export const claudeCandidate = (
  session: SDKSessionInfo,
  scope: CandidateScope & { readonly liveness?: ClaudeLiveSessions },
): Candidate | undefined => {
  if (session.cwd === undefined || session.cwd.length === 0) return undefined;
  return {
    ...(scope.includeContent ? { content: claudeContent(session) } : {}),
    ...(session.createdAt === undefined
      ? {}
      : { createdAt: session.createdAt }),
    cwd: session.cwd,
    executor: EXECUTOR_IDS.claudeCode,
    lastActivity: session.lastModified,
    ...claudeLiveness(session, scope),
    nativeId: session.sessionId,
    observed: observedClaude(session.sessionId, scope.observation),
    sources: scope.sources,
  };
};

/** Codex records no process Maia can read: activity hints alone. */
export const codexCandidate = (
  thread: CodexThread,
  scope: CandidateScope,
): Candidate => ({
  ...(scope.includeContent
    ? {
        content: contentOf({
          preview: thread.preview,
          ...(thread.name === undefined ? {} : { title: thread.name }),
        }),
      }
    : {}),
  createdAt: thread.createdAt,
  cwd: thread.cwd,
  executor: EXECUTOR_IDS.codex,
  lastActivity: thread.updatedAt,
  ...(thread.active
    ? { liveness: "live" as const, livenessEvidence: "vendor-active" as const }
    : quietOr(thread.updatedAt, scope.now, {
        liveness: "unknown",
        livenessEvidence: "no-process-evidence",
      })),
  ...(thread.model === undefined ? {} : { model: thread.model }),
  nativeId: thread.id,
  observed: observedCodex(thread.id, scope.observation),
  sources: scope.sources,
});

const underRoots = (cwd: string, roots: readonly string[] | undefined) =>
  roots === undefined ||
  roots.some((root) => {
    const base = root.endsWith("/") ? root.slice(0, -1) : root;
    return cwd === base || cwd.startsWith(`${base}/`);
  });

type Merged = {
  readonly candidates: readonly Candidate[];
  readonly excluded: DiscoverySessionsListResult["summary"]["excluded"];
};

export type MergeInputs = {
  readonly codex?: CodexThreadListing;
  readonly knowledge: MaiaKnowledge;
  readonly parameters: DiscoverySessionsListParameters;
};

const isMaiaOwned = (knowledge: MaiaKnowledge, key: string) =>
  knowledge.maiaNativeKeys.has(key) && !knowledge.adoptions.has(key);

/** Keeps what the adoption and liveness filters ask for. */
const matchesFilters = (candidate: Candidate, inputs: MergeInputs): boolean => {
  const { adopted, observed } = inputs.parameters;
  const isAdopted = inputs.knowledge.adoptions.has(
    nativeKey(candidate.executor, candidate.nativeId),
  );
  return (
    (adopted === undefined || isAdopted === (adopted === "only")) &&
    (observed === undefined || candidate.observed === observed)
  );
};

/** Drops sessions Maia owns, those outside the requested roots and those the filters leave out. */
export const mergeCandidates = (
  vendor: readonly Candidate[],
  inputs: MergeInputs,
): Merged => {
  const byKey = new Map(
    vendor.map((candidate) => [
      nativeKey(candidate.executor, candidate.nativeId),
      candidate,
    ]),
  );
  const all = [...byKey.entries()];
  const kept = all.filter(([key]) => !isMaiaOwned(inputs.knowledge, key));
  const inside = kept
    .map(([, candidate]) => candidate)
    .filter((candidate) => underRoots(candidate.cwd, inputs.parameters.roots));
  return {
    candidates: inside.filter((candidate) => matchesFilters(candidate, inputs)),
    excluded: {
      maiaOwned: all.length - kept.length + (inputs.codex?.maiaOwned ?? 0),
      outsideRoots: kept.length - inside.length,
      subagent: inputs.codex?.subagent ?? 0,
    },
  };
};

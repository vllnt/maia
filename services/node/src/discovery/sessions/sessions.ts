import {
  DEFAULT_DISCOVERY_WINDOW_DAYS,
  type DiscoverySessionsListParameters,
  type DiscoverySessionsListResult,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type ClaudeLiveSessions,
  type CodexThreadListing,
  makeSessionLocator,
  readLiveClaudeSessions,
} from "../sources/index.js";

import {
  type Candidate,
  type CandidateScope,
  claudeCandidate,
  codexCandidate,
} from "./candidates.js";
import type { DiscoveryServices } from "./native-session.js";
import { assembleScan } from "./scan.js";

type SourceError = DiscoverySessionsListResult["sourceErrors"][number];
type Source = DiscoverySessionsListParameters["sources"][number];

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

type Scope = CandidateScope & { readonly since: number };

const sourceError = (source: Source, error: NodeRuntimeError): SourceError => ({
  code:
    error.code === "command_not_implemented"
      ? "executable_unauthorized"
      : "source_unavailable",
  message: error.message.slice(0, 256),
  source,
});

const liveClaudeSessions = (
  services: DiscoveryServices,
): Effect.Effect<ClaudeLiveSessions> =>
  services.claudeConfigRoot === undefined
    ? Effect.succeed({ complete: false, live: new Set<string>() })
    : readLiveClaudeSessions(services.fileSystem, services.claudeConfigRoot);

/** Interactive Claude sessions in the window. */
const readClaude = Effect.fn("Discovery.readClaude")(function* (
  services: DiscoveryServices,
  scope: Scope,
) {
  const listed = yield* services.claude.list;
  const sessions = listed.filter(
    (session) => session.lastModified >= scope.since,
  );
  const liveness = yield* liveClaudeSessions(services);
  const claudeScope = {
    ...scope,
    liveness,
    sources: ["claude"] as const,
  };
  return sessions.flatMap((session) => {
    const candidate = claudeCandidate(session, claudeScope);
    return candidate === undefined ? [] : [candidate];
  });
});

const codexCandidates = (
  listing: CodexThreadListing,
  scope: Scope,
): readonly Candidate[] =>
  listing.threads.map((thread) =>
    codexCandidate(thread, { ...scope, sources: ["codex"] }),
  );

type Collected = {
  readonly candidates: readonly Candidate[];
  readonly codex?: CodexThreadListing;
  readonly errors: readonly SourceError[];
};

type Outcome<TValue> =
  | undefined
  | { readonly _tag: "Failure"; readonly failure: NodeRuntimeError }
  | { readonly _tag: "Success"; readonly success: TValue };

const successOf = <TValue>(outcome: Outcome<TValue>): TValue | undefined =>
  outcome?._tag === "Success" ? outcome.success : undefined;

const errorOf = (
  source: Source,
  outcome: Outcome<unknown>,
): readonly SourceError[] =>
  outcome?._tag === "Failure" ? [sourceError(source, outcome.failure)] : [];

/** Each vendor answers or reports its own error; one never hides the other. */
const collectVendors = Effect.fn("Discovery.collectVendors")(function* (
  services: DiscoveryServices,
  scope: Scope,
): Effect.fn.Return<Collected> {
  const [claude, codex] = yield* Effect.all(
    [
      scope.sources.includes("claude")
        ? Effect.result(readClaude(services, scope))
        : Effect.undefined,
      scope.sources.includes("codex")
        ? Effect.result(services.codex.list(scope.since))
        : Effect.undefined,
    ],
    { concurrency: 2 },
  );
  const listing = successOf(codex);
  return {
    candidates: [
      ...(successOf(claude) ?? []),
      ...(listing === undefined ? [] : codexCandidates(listing, scope)),
    ],
    ...(listing === undefined ? {} : { codex: listing }),
    errors: [...errorOf("claude", claude), ...errorOf("codex", codex)],
  };
});

const scopeOf = Effect.fn("Discovery.scopeOf")(function* (
  parameters: DiscoverySessionsListParameters,
) {
  const now = yield* Clock.currentTimeMillis;
  const days = parameters.sinceDays ?? DEFAULT_DISCOVERY_WINDOW_DAYS;
  return {
    includeContent: parameters.includeContentFields === true,
    now,
    since: now - days * DAY_MILLISECONDS,
    sources: parameters.sources,
  } satisfies Scope;
});

/**
 * Lists native sessions across the requested stores: metadata, plus content
 * fields on request. A store Maia cannot read reports a source error, and the
 * others still answer.
 */
export const listDiscoveredSessions = Effect.fn("Discovery.listSessions")(
  function* (
    services: DiscoveryServices,
    parameters: DiscoverySessionsListParameters,
  ): Effect.fn.Return<DiscoverySessionsListResult, NodeRuntimeError> {
    const scope = yield* scopeOf(parameters);
    const vendors = yield* collectVendors(services, scope);
    return yield* assembleScan(
      vendors.candidates,
      {
        ...(vendors.codex === undefined ? {} : { codex: vendors.codex }),
        errors: vendors.errors,
        knowledge: yield* services.database.readDiscoveryKnowledge,
        parameters,
        since: scope.since,
      },
      makeSessionLocator(services.fileSystem),
    );
  },
);

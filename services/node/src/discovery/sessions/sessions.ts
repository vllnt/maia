import {
  DEFAULT_DISCOVERY_WINDOW_DAYS,
  type DiscoverySessionsListParameters,
  type DiscoverySessionsListResult,
  EXECUTOR_IDS,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type ClaudeLiveSessions,
  type CodexThreadListing,
  type ListingWindow,
  makeSessionLocator,
  type Position,
  readAgentProcesses,
  readLiveClaudeSessions,
} from "../sources/index.js";

import {
  type Candidate,
  type CandidateScope,
  claudeCandidate,
  codexCandidate,
} from "./candidates.js";
import type { DiscoveryServices } from "./native-session.js";
import type { Observation } from "./observed/index.js";
import {
  assembleScan,
  cursorPosition,
  listingKey,
  type ScanInputs,
} from "./scan.js";

type SourceError = DiscoverySessionsListResult["sourceErrors"][number];
type Source = DiscoverySessionsListParameters["sources"][number];

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

type Scope = CandidateScope & {
  readonly after?: Position;
  readonly claudeLive?: ClaudeLiveSessions;
  readonly since: number;
};

const windowOf = (
  { after, since }: Scope,
  executor: Candidate["executor"],
): ListingWindow => ({
  ...(after === undefined ? {} : { after }),
  keyOf: listingKey(executor),
  since,
});
const claudeWindow = (scope: Scope) => windowOf(scope, EXECUTOR_IDS.claudeCode);
const codexWindow = (scope: Scope) => windowOf(scope, EXECUTOR_IDS.codex);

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
    ? Effect.succeed({
        complete: false,
        live: new Set<string>(),
        processIds: new Map<string, readonly number[]>(),
      })
    : readLiveClaudeSessions(services.fileSystem, services.claudeConfigRoot);

/** Claude sessions in the window, and whether the window held more than one listing keeps. */
const readClaude = Effect.fn("Discovery.readClaude")(function* (
  services: DiscoveryServices,
  scope: Scope,
) {
  const listed = yield* services.claude.list(claudeWindow(scope));
  const claudeScope = { ...scope, sources: ["claude"] as const };
  return {
    candidates: listed.sessions.flatMap((session) => {
      const candidate = claudeCandidate(session, {
        ...claudeScope,
        ...(scope.claudeLive === undefined
          ? {}
          : { liveness: scope.claudeLive }),
      });
      return candidate === undefined ? [] : [candidate];
    }),
    ...(listed.resumeAfter === undefined
      ? {}
      : { resumeAfter: listed.resumeAfter }),
  };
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
  readonly truncated: ScanInputs["truncated"];
};

type Outcome<TValue> =
  | undefined
  | { readonly _tag: "Failure"; readonly failure: NodeRuntimeError }
  | { readonly _tag: "Success"; readonly success: TValue };

const successOf = <TValue>(outcome: Outcome<TValue>): TValue | undefined =>
  outcome?._tag === "Success" ? outcome.success : undefined;

const resumeOf = (source: Source, resumeAfter: Position | undefined) =>
  resumeAfter === undefined ? [] : [{ resumeAfter, source }];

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
        ? Effect.result(services.codex.list(codexWindow(scope)))
        : Effect.undefined,
    ],
    { concurrency: 2 },
  );
  const listing = successOf(codex);
  const claudeRead = successOf(claude);
  return {
    candidates: [
      ...(claudeRead?.candidates ?? []),
      ...(listing === undefined ? [] : codexCandidates(listing, scope)),
    ],
    ...(listing === undefined ? {} : { codex: listing }),
    errors: [...errorOf("claude", claude), ...errorOf("codex", codex)],
    truncated: [
      ...resumeOf("claude", claudeRead?.resumeAfter),
      ...resumeOf("codex", listing?.resumeAfter),
    ],
  };
});

const scopeOf = Effect.fn("Discovery.scopeOf")(function* (
  services: DiscoveryServices,
  parameters: DiscoverySessionsListParameters,
) {
  const now = yield* Clock.currentTimeMillis;
  const days = parameters.sinceDays ?? DEFAULT_DISCOVERY_WINDOW_DAYS;
  const after = cursorPosition(parameters.cursor);
  const claudeLive = parameters.sources.includes("claude")
    ? yield* liveClaudeSessions(services)
    : undefined;
  const processes = yield* readAgentProcesses(
    services.fileSystem,
    services.processRoot ?? "/proc",
  );
  return {
    ...(after === undefined ? {} : { after }),
    ...(claudeLive === undefined ? {} : { claudeLive }),
    includeContent: parameters.includeContentFields === true,
    now,
    observation: {
      ...(claudeLive === undefined ? {} : { claude: claudeLive }),
      ...(processes === undefined ? {} : { processes }),
    } satisfies Observation,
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
    const scope = yield* scopeOf(services, parameters);
    const vendors = yield* collectVendors(services, scope);
    return yield* assembleScan(
      vendors.candidates,
      {
        ...(vendors.codex === undefined ? {} : { codex: vendors.codex }),
        errors: vendors.errors,
        knowledge: yield* services.database.readDiscoveryKnowledge,
        parameters,
        since: scope.since,
        truncated: vendors.truncated,
      },
      makeSessionLocator(services.fileSystem),
    );
  },
);

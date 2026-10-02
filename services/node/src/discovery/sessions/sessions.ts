import type { SDKSessionInfo } from "@anthropic-ai/claude-agent-sdk";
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
  readT3Snapshot,
  type T3Snapshot,
} from "../sources/index.js";

import {
  type Candidate,
  type CandidateScope,
  claudeCandidate,
  codexCandidate,
} from "./candidates.js";
import type { DiscoveryServices, NativeExecutor } from "./native-session.js";
import { assembleScan } from "./scan.js";

type SourceError = DiscoverySessionsListResult["sourceErrors"][number];
type Source = DiscoverySessionsListParameters["sources"][number];

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
/** T3-referenced Claude sessions the SDK lists as programmatic, read one by one. */
const MAXIMUM_T3_CLAUDE_LOOKUPS = 200;

type Scope = CandidateScope & {
  readonly since: number;
  readonly t3?: T3Snapshot;
};

const sourceError = (source: Source, error: NodeRuntimeError): SourceError => ({
  code:
    error.code === "command_not_implemented"
      ? "executable_unauthorized"
      : "source_unavailable",
  message: error.message.slice(0, 256),
  source,
});

const t3Ids = (scope: Scope, executor: NativeExecutor): readonly string[] =>
  (scope.t3?.threads ?? []).flatMap((thread) =>
    thread.executor === executor &&
    thread.nativeId !== undefined &&
    thread.updatedAt >= scope.since
      ? [thread.nativeId]
      : [],
  );

const sourcesFor = (scope: Scope, source: Source): readonly Source[] =>
  scope.sources.includes(source) ? [source] : [];

const liveClaudeSessions = (
  services: DiscoveryServices,
): Effect.Effect<ClaudeLiveSessions> =>
  services.claudeConfigRoot === undefined
    ? Effect.succeed({ complete: false, live: new Set<string>() })
    : readLiveClaudeSessions(services.fileSystem, services.claudeConfigRoot);

/**
 * Interactive Claude sessions in the window, plus those T3 references, which
 * the SDK lists as programmatic because T3 drives them through the SDK.
 */
const claudeSessions = Effect.fn("Discovery.claudeSessions")(function* (
  services: DiscoveryServices,
  scope: Scope,
) {
  const listed = scope.sources.includes("claude")
    ? yield* services.claude.list
    : [];
  const recent = listed.filter(
    (session) => session.lastModified >= scope.since,
  );
  const known = new Set(recent.map((session) => session.sessionId));
  const missing = t3Ids(scope, "claude-code")
    .filter((id) => !known.has(id))
    .slice(0, MAXIMUM_T3_CLAUDE_LOOKUPS);
  const looked = yield* Effect.forEach(
    missing,
    (id) => services.claude.info(id).pipe(Effect.catch(() => Effect.undefined)),
    { concurrency: 4 },
  );
  return [...recent, ...looked].filter(
    (session): session is SDKSessionInfo => session !== undefined,
  );
});

const readClaude = Effect.fn("Discovery.readClaude")(function* (
  services: DiscoveryServices,
  scope: Scope,
) {
  const sessions = yield* claudeSessions(services, scope);
  const liveness = yield* liveClaudeSessions(services);
  const claudeScope = {
    ...scope,
    liveness,
    sources: sourcesFor(scope, "claude"),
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
    codexCandidate(thread, { ...scope, sources: sourcesFor(scope, "codex") }),
  );

type Collected = {
  readonly candidates: readonly Candidate[];
  readonly codex?: CodexThreadListing;
  readonly errors: readonly SourceError[];
};

const wanted = (scope: Scope, source: "claude" | "codex") =>
  scope.sources.includes(source) ||
  t3Ids(scope, source === "claude" ? "claude-code" : "codex-cli").length > 0;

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
      wanted(scope, "claude")
        ? Effect.result(readClaude(services, scope))
        : Effect.undefined,
      wanted(scope, "codex")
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

type T3Read = {
  readonly errors: readonly SourceError[];
  readonly snapshot?: T3Snapshot;
};

const readOptionalT3 = (
  services: DiscoveryServices,
  sources: readonly Source[],
): Effect.Effect<T3Read> => {
  if (!sources.includes("t3")) return Effect.succeed({ errors: [] });
  if (services.t3Home === undefined)
    return Effect.succeed({
      errors: [
        {
          code: "source_unavailable",
          message: "The Node knows no home directory for Tool3.",
          source: "t3",
        },
      ],
    });
  return readT3Snapshot(services.t3Home).pipe(
    Effect.map((snapshot): T3Read => ({ errors: [], snapshot })),
    Effect.catch((error) =>
      Effect.succeed({ errors: [{ ...error, source: "t3" as const }] }),
    ),
  );
};

const windowed = (
  snapshot: T3Snapshot | undefined,
  since: number,
): T3Snapshot | undefined =>
  snapshot === undefined
    ? undefined
    : {
        ...snapshot,
        threads: snapshot.threads.filter((thread) => thread.updatedAt >= since),
      };

const scopeOf = Effect.fn("Discovery.scopeOf")(function* (
  services: DiscoveryServices,
  parameters: DiscoverySessionsListParameters,
) {
  const now = yield* Clock.currentTimeMillis;
  const days = parameters.sinceDays ?? DEFAULT_DISCOVERY_WINDOW_DAYS;
  const since = now - days * DAY_MILLISECONDS;
  const t3 = yield* readOptionalT3(services, parameters.sources);
  const snapshot = windowed(t3.snapshot, since);
  const scope: Scope = {
    includeContent: parameters.includeContentFields === true,
    now,
    since,
    sources: parameters.sources,
    ...(snapshot === undefined ? {} : { t3: snapshot }),
  };
  return { errors: t3.errors, scope };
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
    const { errors, scope } = yield* scopeOf(services, parameters);
    const vendors = yield* collectVendors(services, scope);
    return yield* assembleScan(
      vendors.candidates,
      {
        ...(vendors.codex === undefined ? {} : { codex: vendors.codex }),
        errors: [...errors, ...vendors.errors],
        knowledge: yield* services.database.readDiscoveryKnowledge,
        parameters,
        since: scope.since,
        ...(scope.t3 === undefined ? {} : { t3: scope.t3 }),
      },
      makeSessionLocator(services.fileSystem),
    );
  },
);

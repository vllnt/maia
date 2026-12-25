import type {
  CodeHostAccess,
  WorkspaceCodeHostAccessShowParameters,
  WorkspaceCodeHostShowParameters,
  WorkspaceCodeHostShowResult,
} from "@maiaos/protocol";
import { Clock, DateTime, Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  GhReadFailure,
  type GhVariables,
  type GithubHostReader,
} from "../host/index.js";
import type { GithubDatabaseOperations } from "../index.js";

import {
  accessOfRead,
  type CodeHostTarget,
  isTransient,
  refusedAccess,
  targetOf,
} from "./access.js";
import type { CacheAnswer, CodeHostCache, TransientFailure } from "./cache.js";
import {
  ACCESS_QUERY,
  ISSUES_QUERY,
  type ListFilter,
  type ListPage,
  listVariables,
  PULL_REQUESTS_QUERY,
  searchQueryOf,
} from "./queries.js";

/** The Node services the lists read through, under the Node's own names. */
export type CodeHostListingInput = {
  /** The Session linked to each of a repository's pull requests. */
  readonly database: Pick<GithubDatabaseOperations, "linkedPrSessions">;
  /** The host's `gh`, which every read goes through (D-461). */
  readonly githubHost: Pick<GithubHostReader, "graphql">;
  readonly sessionWorktrees: {
    /** The checkout's code host, detected from its remote without the network. */
    readonly codeHost: (
      parameters: WorkspaceCodeHostShowParameters,
    ) => Effect.Effect<WorkspaceCodeHostShowResult, NodeRuntimeError>;
  };
};

export type Decode<TValue> = (
  target: CodeHostTarget,
  body: string,
) => TValue | undefined;

/** One kind of answer: the cache it keeps, the query that reads it, and the answer a refusal gives. */
export type Kind<TValue> = {
  readonly accessOf: (value: TValue) => CodeHostAccess;
  readonly cache: CodeHostCache<TValue>;
  readonly decode: Decode<TValue>;
  readonly refused: (access: CodeHostAccess) => TValue;
};

/** The input, and a way to drop every answer the caches hold for a repository. */
export type Listing = CodeHostListingInput & {
  readonly forget: (target: CodeHostTarget) => Effect.Effect<void>;
};

type ListParameters = ListFilter & {
  readonly refresh?: boolean | undefined;
  readonly workspaceId: string;
};

export const isoOf = (milliseconds: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(milliseconds));

const freshnessOf = <TValue>(
  workspaceId: string,
  answer: Pick<
    CacheAnswer<TValue>,
    "observedAtMilliseconds" | "refreshError" | "refreshing"
  >,
) => ({
  observedAt: isoOf(answer.observedAtMilliseconds),
  ...(answer.refreshError === undefined
    ? {}
    : { refreshError: answer.refreshError }),
  refreshing: answer.refreshing,
  workspaceId,
});

/** The freshness of an answer the Node gave without reading GitHub. */
const answeredNow = (workspaceId: string) =>
  Effect.map(Clock.currentTimeMillis, (milliseconds) =>
    freshnessOf(workspaceId, {
      observedAtMilliseconds: milliseconds,
      refreshing: false,
    }),
  );

/** A body decoded into an answer; a body that does not decode reads as unavailable. */
const decodedBody =
  <TValue>(decode: Decode<TValue>, target: CodeHostTarget) =>
  (body: string) => {
    const value = decode(target, body);
    return value === undefined
      ? Effect.fail(new GhReadFailure({ reason: "unavailable" }))
      : Effect.succeed(value);
  };

/**
 * One GraphQL read decoded into an answer. A refusal a retry may lift fails
 * the read, so an older answer may stand; any other refusal is the answer,
 * caches like one, and drops every other answer held for the repository, so
 * no list outlives the access that let the Node read it.
 */
export const readThrough = <TValue>(
  listing: Listing,
  target: CodeHostTarget,
  {
    accessOf,
    decode,
    query,
    refused,
    variables,
  }: Pick<Kind<TValue>, "accessOf" | "decode" | "refused"> & {
    readonly query: string;
    readonly variables: GhVariables;
  },
): Effect.Effect<TValue, TransientFailure> =>
  listing.githubHost.graphql(query, variables).pipe(
    Effect.flatMap(decodedBody(decode, target)),
    Effect.catchTag("GhReadFailure", ({ reason }) =>
      isTransient(reason)
        ? Effect.fail(reason)
        : Effect.succeed(
            refused(accessOfRead(reason, target.host, target.repository)),
          ),
    ),
    Effect.tap((value) =>
      accessOf(value).state === "connected"
        ? Effect.void
        : listing.forget(target),
    ),
  );

/** The cache's answer, with a refusal in its place when the first read failed. */
export const cachedAnswer = <TValue>(
  kind: Kind<TValue>,
  target: CodeHostTarget,
  request: Parameters<CodeHostCache<TValue>["get"]>[0],
) =>
  Effect.map(kind.cache.get(request), (answer) => ({
    answer,
    value:
      answer.value ??
      kind.refused(
        refusedAccess(
          answer.refreshError ?? "unavailable",
          target.host,
          target.repository,
        ),
      ),
  }));

export const keyOf = (target: CodeHostTarget, parts: readonly unknown[]) =>
  JSON.stringify([target.repository.toLowerCase(), ...parts]);

/** Whether a key is one of the repository's: every key starts with its JSON-quoted name. */
export const isKeyOf = (target: CodeHostTarget) => {
  const prefix = `${keyOf(target, []).slice(0, -1)},`;
  return (key: string) => key.startsWith(prefix);
};

const listKey = (target: CodeHostTarget, kind: string, filter: ListFilter) =>
  keyOf(target, [
    kind,
    filter.state,
    filter.mine === true,
    filter.draft ?? "any",
    filter.limit,
    filter.afterCursor ?? "",
  ]);

/** One page of a list: from detection alone when GitHub need not answer, else from the cache. */
export const listPage = <TItem>(
  input: Listing,
  kind: Kind<ListPage<TItem>> & { readonly search: "issue" | "pr" },
  { refresh, workspaceId, ...filter }: ListParameters,
) =>
  Effect.gen(function* () {
    const target = targetOf(
      yield* input.sessionWorktrees.codeHost({ workspaceId }),
    );
    if (!("name" in target))
      return {
        ...(yield* answeredNow(workspaceId)),
        access: target,
        items: [],
      };
    const search = searchQueryOf(kind.search, target.repository, filter);
    const { answer, value } = yield* cachedAnswer(kind, target, {
      key: listKey(target, kind.search, filter),
      read: readThrough(input, target, {
        ...kind,
        query: kind.search === "pr" ? PULL_REQUESTS_QUERY : ISSUES_QUERY,
        variables: listVariables(target.name, search, filter),
      }),
      refresh: refresh === true,
    });
    return { ...freshnessOf(workspaceId, answer), ...value };
  });

export const accessShow = (
  input: Listing,
  kind: Kind<CodeHostAccess>,
  { refresh, workspaceId }: WorkspaceCodeHostAccessShowParameters,
) =>
  Effect.gen(function* () {
    const method = "workspace.code-host.access.show" as const;
    const target = targetOf(
      yield* input.sessionWorktrees.codeHost({ workspaceId }),
    );
    if (!("name" in target))
      return { ...(yield* answeredNow(workspaceId)), access: target, method };
    const { answer, value } = yield* cachedAnswer(kind, target, {
      key: keyOf(target, ["access"]),
      read: readThrough(input, target, {
        ...kind,
        query: ACCESS_QUERY,
        variables: target.name,
      }),
      refresh: refresh === true,
    });
    return { ...freshnessOf(workspaceId, answer), access: value, method };
  });

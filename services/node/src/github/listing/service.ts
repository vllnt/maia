import type {
  CodeHostAccess,
  CodeHostPullRequest,
  WorkspaceCodeHostAccessShowParameters,
  WorkspaceCodeHostAccessShowResult,
  WorkspaceCodeHostIssuesListParameters,
  WorkspaceCodeHostIssuesListResult,
  WorkspaceCodeHostPullRequestsListParameters,
  WorkspaceCodeHostPullRequestsListResult,
  WorkspaceCodeHostShowParameters,
  WorkspaceCodeHostShowResult,
} from "@maiaos/protocol";
import { Clock, DateTime, Effect, type Scope } from "effect";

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
import {
  type CacheAnswer,
  type CodeHostCache,
  makeCodeHostCache,
  makeReadBudget,
  type ReadBudget,
  type TransientFailure,
} from "./cache.js";
import {
  ACCESS_QUERY,
  accessOfBody,
  issuePageOf,
  ISSUES_QUERY,
  type ListFilter,
  type ListPage,
  listVariables,
  PULL_REQUESTS_QUERY,
  pullRequestPageOf,
  searchQueryOf,
} from "./queries.js";

/** The reads a Workspace's code host panel makes: access, pull requests and issues. */
export type CodeHostListing = {
  readonly accessShow: (
    parameters: WorkspaceCodeHostAccessShowParameters,
  ) => Effect.Effect<WorkspaceCodeHostAccessShowResult, NodeRuntimeError>;
  readonly issues: (
    parameters: WorkspaceCodeHostIssuesListParameters,
  ) => Effect.Effect<WorkspaceCodeHostIssuesListResult, NodeRuntimeError>;
  readonly pullRequests: (
    parameters: WorkspaceCodeHostPullRequestsListParameters,
  ) => Effect.Effect<WorkspaceCodeHostPullRequestsListResult, NodeRuntimeError>;
};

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

type Decode<TValue> = (
  target: CodeHostTarget,
  body: string,
) => TValue | undefined;

/** One kind of answer: the cache it keeps, the query that reads it, and the answer a refusal gives. */
type Kind<TValue> = {
  readonly accessOf: (value: TValue) => CodeHostAccess;
  readonly cache: CodeHostCache<TValue>;
  readonly decode: Decode<TValue>;
  readonly refused: (access: CodeHostAccess) => TValue;
};

/** The input, and a way to drop every answer the caches hold for a repository. */
type Listing = CodeHostListingInput & {
  readonly forget: (target: CodeHostTarget) => Effect.Effect<void>;
};

type ListParameters = ListFilter & {
  readonly refresh?: boolean | undefined;
  readonly workspaceId: string;
};

const isoOf = (milliseconds: number) =>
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
const readThrough = <TValue>(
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
const cachedAnswer = <TValue>(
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

const keyOf = (target: CodeHostTarget, parts: readonly unknown[]) =>
  JSON.stringify([target.repository.toLowerCase(), ...parts]);

/** Whether a key is one of the repository's: every key starts with its JSON-quoted name. */
const isKeyOf = (target: CodeHostTarget) => {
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
const listPage = <TItem>(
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

/** Names the Session linked to each pull request, read from the Node's own links at answer time. */
const withSessions = (
  input: CodeHostListingInput,
  page: {
    readonly access: CodeHostAccess;
    readonly items: readonly CodeHostPullRequest[];
    readonly workspaceId: string;
  },
) =>
  page.access.state === "connected"
    ? Effect.map(
        input.database.linkedPrSessions({
          numbers: page.items.map(({ number }) => number),
          repository: page.access.repository,
          workspaceId: page.workspaceId,
        }),
        (linked) =>
          page.items.map((item) => {
            const sessionId = linked.get(item.number);
            return sessionId === undefined ? item : { ...item, sessionId };
          }),
      )
    : Effect.succeed(page.items);

const accessShow = (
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

const pageAccess = ({ access }: ListPage<unknown>) => access;

const emptyPage =
  <TItem>() =>
  (access: CodeHostAccess): ListPage<TItem> => ({ access, items: [] });

const decodedWith =
  <TValue>(
    decode: (
      host: string,
      repository: string,
      body: string,
    ) => TValue | undefined,
  ): Decode<TValue> =>
  ({ host, repository }, body) =>
    decode(host, repository, body);

/** A list's kind: its own cache over the shared budget, and the search it runs. */
const listKind = <TItem, TSearch extends "issue" | "pr">(
  budget: ReadBudget,
  decode: Decode<ListPage<TItem>>,
  search: TSearch,
) =>
  Effect.map(makeCodeHostCache<ListPage<TItem>>(budget), (cache) => ({
    accessOf: pageAccess,
    cache,
    decode,
    refused: emptyPage<TItem>(),
    search,
  }));

/** The three kinds of answer, each with its own cache over the one read budget. */
const kindsOf = (budget: ReadBudget) =>
  Effect.all({
    access: Effect.map(
      makeCodeHostCache<CodeHostAccess>(budget),
      (cache): Kind<CodeHostAccess> => ({
        accessOf: (access) => access,
        cache,
        decode: decodedWith(accessOfBody),
        refused: (refusal) => refusal,
      }),
    ),
    issues: listKind(budget, decodedWith(issuePageOf), "issue"),
    pulls: listKind(budget, decodedWith(pullRequestPageOf), "pr"),
  });

/** Drops every answer the caches hold for a repository. */
const forgetIn =
  (caches: readonly Pick<CodeHostCache<unknown>, "forget">[]) =>
  (target: CodeHostTarget) =>
    Effect.forEach(caches, (cache) => cache.forget(isKeyOf(target)), {
      discard: true,
    });

/**
 * Reads a Workspace's repository on GitHub through the host's `gh`, behind
 * the Node's in-memory cache. Detection runs first and needs no network: a
 * checkout without a remote, or with one on another host, answers at once.
 */
export const makeCodeHostListing = (
  input: CodeHostListingInput,
): Effect.Effect<CodeHostListing, never, Scope.Scope> =>
  Effect.map(
    Effect.flatMap(makeReadBudget, kindsOf),
    ({ access, issues, pulls }) => {
      const listing: Listing = {
        ...input,
        forget: forgetIn([access.cache, issues.cache, pulls.cache]),
      };
      return {
        accessShow: (parameters) => accessShow(listing, access, parameters),
        issues: (parameters) =>
          Effect.map(listPage(listing, issues, parameters), (page) => ({
            ...page,
            method: "workspace.code-host.issues.list" as const,
          })),
        pullRequests: (parameters) =>
          Effect.flatMap(listPage(listing, pulls, parameters), (page) =>
            Effect.map(withSessions(listing, page), (items) => ({
              ...page,
              items,
              method: "workspace.code-host.pull-requests.list" as const,
            })),
          ),
      };
    },
  );

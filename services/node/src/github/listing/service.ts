import type {
  CodeHostAccess,
  CodeHostPullRequest,
  PrStatusResult,
  WorkspaceCodeHostAccessShowParameters,
  WorkspaceCodeHostAccessShowResult,
  WorkspaceCodeHostIssuesListParameters,
  WorkspaceCodeHostIssuesListResult,
  WorkspaceCodeHostPullRequestsListParameters,
  WorkspaceCodeHostPullRequestsListResult,
} from "@maiaos/protocol";
import { Effect, type Scope } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import { type CodeHostTarget, repositoryNameOf } from "./access.js";
import {
  type CodeHostCache,
  makeCodeHostCache,
  makeReadBudget,
  type ReadBudget,
} from "./cache.js";
import {
  accessOfBody,
  issuePageOf,
  type ListPage,
  PULL_REQUEST_QUERY,
  pullRequestPageOf,
  type PullRequestRead,
  pullRequestReadOf,
} from "./queries.js";
import {
  accessShow,
  cachedAnswer,
  type CodeHostListingInput,
  type Decode,
  isKeyOf,
  isoOf,
  keyOf,
  type Kind,
  type Listing,
  listPage,
  readThrough,
} from "./read-through.js";
export { type CodeHostListingInput } from "./read-through.js";

type PrStatus = PrStatusResult["statuses"][number];

/** What `pr.status` shows of a pull request the host's `gh` reads: its summary, or why there is none. */
export type PullRequestSummary =
  | { readonly summary: NonNullable<PrStatus["summary"]> }
  | { readonly summaryError: NonNullable<PrStatus["summaryError"]> };

/** The reads a Workspace's code host panel makes: access, pull requests and issues. */
export type CodeHostListing = {
  readonly accessShow: (
    parameters: WorkspaceCodeHostAccessShowParameters,
  ) => Effect.Effect<WorkspaceCodeHostAccessShowResult, NodeRuntimeError>;
  readonly issues: (
    parameters: WorkspaceCodeHostIssuesListParameters,
  ) => Effect.Effect<WorkspaceCodeHostIssuesListResult, NodeRuntimeError>;
  /** One pull request on github.com by repository and number, behind the same cache and read budget. */
  readonly pullRequest: (target: {
    readonly number: number;
    readonly repository: string;
  }) => Effect.Effect<PullRequestSummary>;
  readonly pullRequests: (
    parameters: WorkspaceCodeHostPullRequestsListParameters,
  ) => Effect.Effect<WorkspaceCodeHostPullRequestsListResult, NodeRuntimeError>;
};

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

/** A link names a repository on github.com, the one host the Node reads (D-461). */
const GITHUB_HOST = "github.com";

type SummaryError = NonNullable<PrStatus["summaryError"]>;

/** A Map, so an access state reads the refusals a status names and no other. */
const SUMMARY_ERRORS: ReadonlyMap<string, SummaryError> = new Map(
  (
    [
      "gh_missing",
      "gh_signed_out",
      "host_authority_off",
      "no_access",
      "rate_limited",
      "unavailable",
    ] satisfies readonly SummaryError[]
  ).map((state) => [state, state]),
);

/** Why a read gave no pull request; a connected read that left it out was unavailable. */
const summaryErrorOf = (access: CodeHostAccess): SummaryError =>
  SUMMARY_ERRORS.get(access.state) ?? "unavailable";

const summaryOf = (
  { access, pullRequest }: PullRequestRead,
  observedAt: string,
): PullRequestSummary => {
  if (pullRequest === undefined)
    return { summaryError: summaryErrorOf(access) };
  const { author: _author, number: _number, ...fields } = pullRequest;
  return { summary: { ...fields, observedAt } };
};

const pullRequestSummary = (
  input: Listing,
  kind: Kind<PullRequestRead>,
  {
    number,
    repository,
  }: { readonly number: number; readonly repository: string },
) =>
  Effect.gen(function* () {
    const name = repositoryNameOf(repository);
    if (name === undefined)
      return { summaryError: "unavailable" } satisfies PullRequestSummary;
    const target = { host: GITHUB_HOST, name, repository };
    const { answer, value } = yield* cachedAnswer(kind, target, {
      key: keyOf(target, ["pull", number]),
      read: readThrough(input, target, {
        ...kind,
        query: PULL_REQUEST_QUERY,
        variables: { ...name, number },
      }),
      refresh: false,
    });
    return summaryOf(value, isoOf(answer.observedAtMilliseconds));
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
    pull: Effect.map(
      makeCodeHostCache<PullRequestRead>(budget),
      (cache): Kind<PullRequestRead> => ({
        accessOf: ({ access }) => access,
        cache,
        decode: decodedWith(pullRequestReadOf),
        refused: (access) => ({ access }),
      }),
    ),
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
    ({ access, issues, pull, pulls }) => {
      const listing: Listing = {
        ...input,
        forget: forgetIn([access.cache, issues.cache, pull.cache, pulls.cache]),
      };
      return {
        accessShow: (parameters) => accessShow(listing, access, parameters),
        issues: (parameters) =>
          Effect.map(listPage(listing, issues, parameters), (page) => ({
            ...page,
            method: "workspace.code-host.issues.list" as const,
          })),
        pullRequest: (target) => pullRequestSummary(listing, pull, target),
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

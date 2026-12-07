import {
  type SourceControlRepositoriesListParameters,
  type SourceControlRepositoriesListResult,
  sourceControlRepositoriesListResultSchema,
  type SourceControlRepository,
} from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";

import type { GhReadReason, GhVariables, GithubHostReader } from "./gh-cli.js";

type ListState = SourceControlRepositoriesListResult["state"];

const HOST = "github.com";
/** The repositories one answer holds, the protocol's bound. */
const MAXIMUM = 50;
/** The account's own repositories a search filters, the latest push first. */
const OWN_FOR_SEARCH = 100;
/** What a search adds from GitHub's whole index after the account's own matches. */
const SEARCHED = 20;
/**
 * One list's time limit: inside a client's 5-second request deadline, so
 * the Node answers `unavailable` before the client gives up.
 */
const LIST_DEADLINE = "4 seconds";
const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/u;

const REPOSITORY_FIELDS = "nameWithOwner description isPrivate pushedAt";
const OWN = `viewer{repositories(first:$own,orderBy:{field:PUSHED_AT,direction:DESC},affiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],ownerAffiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER]){totalCount nodes{${REPOSITORY_FIELDS}}}}`;
const LIST_QUERY = `query($own:Int!){${OWN}}`;
const SEARCH_QUERY = `query($own:Int!,$q:String!,$searched:Int!){${OWN} search(query:$q,type:REPOSITORY,first:$searched){repositoryCount nodes{... on Repository{${REPOSITORY_FIELDS}}}}}`;

const nodeEffectSchema = Schema.Struct({
  description: Schema.optional(Schema.NullOr(Schema.String)),
  isPrivate: Schema.optional(Schema.Boolean),
  nameWithOwner: Schema.optional(Schema.String),
  pushedAt: Schema.optional(Schema.NullOr(Schema.String)),
});
const connectionEffectSchema = Schema.Struct({
  nodes: Schema.Array(Schema.NullOr(nodeEffectSchema)),
});
const bodyEffectSchema = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      search: Schema.optional(
        Schema.Struct({
          ...connectionEffectSchema.fields,
          repositoryCount: Schema.Number,
        }),
      ),
      viewer: Schema.Struct({
        repositories: Schema.Struct({
          ...connectionEffectSchema.fields,
          totalCount: Schema.Number,
        }),
      }),
    }),
  }),
);
type Body = typeof bodyEffectSchema.Type;
type GraphNode = typeof nodeEffectSchema.Type;

/** Each refusal's state; the reasons no fix names read as `unavailable`. */
const STATE_OF: ReadonlyMap<GhReadReason, ListState> = new Map([
  ["gh_missing", "tool_missing"],
  ["host_authority_off", "host_authority_off"],
  ["rate_limited", "rate_limited"],
  ["signed_out", "signed_out"],
]);

const answer = (
  state: ListState,
  repositories: readonly SourceControlRepository[] = [],
  limited = false,
): SourceControlRepositoriesListResult => ({
  limited,
  method: "source-control.repositories.list",
  provider: "github",
  repositories,
  state,
});

/** A node the protocol can carry: without a description past its bound, and none for a malformed node. */
const repositoryOf = (
  node: GraphNode | null,
): Option.Option<SourceControlRepository> => {
  if (node?.nameWithOwner === undefined) return Option.none();
  const candidate = {
    host: HOST,
    name: node.nameWithOwner,
    private: node.isPrivate ?? false,
    ...(node.pushedAt === null || node.pushedAt === undefined
      ? {}
      : { pushedAt: node.pushedAt }),
  };
  const described =
    node.description === null || node.description === undefined
      ? candidate
      : { ...candidate, description: node.description };
  return Option.fromNullishOr(
    [described, candidate]
      .map((value) => answer("ready", [value]))
      .find(
        (value) =>
          sourceControlRepositoriesListResultSchema.safeParse(value).success,
      )?.repositories[0],
  );
};

const repositoriesOf = (
  nodes: readonly (GraphNode | null)[],
): readonly SourceControlRepository[] =>
  nodes.flatMap((node) => Option.toArray(repositoryOf(node)));

/**
 * GitHub's search text for a query: `owner/text` looks under that owner
 * alone, by name; any other text looks by name across what the account can
 * read, its private repositories among them.
 */
export const searchTextOf = (query: string): string => {
  const slash = query.indexOf("/");
  const owner = query.slice(0, slash);
  if (slash <= 0 || !OWNER.test(owner)) return `${query} in:name`;
  const rest = query.slice(slash + 1).trim();
  return rest === "" ? `user:${owner}` : `${rest} in:name user:${owner}`;
};

/** The account's own matches first, the latest push first, then the search's others, cut to the bound. */
const matched = (body: Body, query: string) => {
  const needle = query.toLowerCase();
  const own = repositoriesOf(body.data.viewer.repositories.nodes).filter(
    ({ name }) => name.toLowerCase().includes(needle),
  );
  const ownNames = new Set(own.map(({ name }) => name.toLowerCase()));
  const searched = body.data.search;
  const others = repositoriesOf(searched?.nodes ?? []).filter(
    ({ name }) => !ownNames.has(name.toLowerCase()),
  );
  const all = [...own, ...others];
  return answer(
    "ready",
    all.slice(0, MAXIMUM),
    all.length > MAXIMUM ||
      (searched !== undefined &&
        searched.repositoryCount > searched.nodes.length),
  );
};

const listed = (body: Body) => {
  const { nodes, totalCount } = body.data.viewer.repositories;
  return answer("ready", repositoriesOf(nodes), totalCount > nodes.length);
};

/** The one GraphQL read a list makes, and how its body becomes the answer. */
type ListRead = {
  readonly query: string;
  readonly toAnswer: (body: Body) => SourceControlRepositoriesListResult;
  readonly variables: GhVariables;
};

const readFor = (query: string | undefined): ListRead =>
  query === undefined
    ? {
        query: LIST_QUERY,
        toAnswer: listed,
        variables: { own: MAXIMUM },
      }
    : {
        query: SEARCH_QUERY,
        toAnswer: (body: Body) => matched(body, query),
        variables: {
          own: OWN_FOR_SEARCH,
          q: searchTextOf(query),
          searched: SEARCHED,
        },
      };

/**
 * `source-control.repositories.list`: the repositories the host's signed-in
 * `gh` reaches, through one bounded GraphQL read. Without text, the
 * account's own, its collaborations and its organizations', the latest
 * push first; with text, those whose name holds it, then GitHub's search.
 * A refusal answers an empty list with its state, never an error.
 */
export const listSourceControlRepositories = (
  host: Pick<GithubHostReader, "graphql">,
  { query }: SourceControlRepositoriesListParameters,
): Effect.Effect<SourceControlRepositoriesListResult> => {
  const read = readFor(query);
  return host.graphql(read.query, read.variables).pipe(
    Effect.map((text) =>
      Option.match(Schema.decodeUnknownOption(bodyEffectSchema)(text), {
        onNone: () => answer("unavailable"),
        onSome: read.toAnswer,
      }),
    ),
    Effect.timeoutOrElse({
      duration: LIST_DEADLINE,
      orElse: () => Effect.succeed(answer("unavailable")),
    }),
    Effect.catchTag("GhReadFailure", ({ reason }) =>
      Effect.succeed(answer(STATE_OF.get(reason) ?? "unavailable")),
    ),
  );
};

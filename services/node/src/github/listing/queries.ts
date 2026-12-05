import {
  type CodeHostAccess,
  type CodeHostIssue,
  codeHostIssueSchema,
  type CodeHostPullRequest,
  codeHostPullRequestSchema,
  hasControlCharacter,
  MAX_CODE_HOST_LIST_PAGE,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

import type { GhVariables } from "../host/index.js";

import { refusedAccess } from "./access.js";

const LABEL_LIMIT = 10;
const utf8 = new TextEncoder();
/** A page cursor the protocol carries; another one ends the list. */
const CURSOR = /^[A-Za-z0-9+/=_-]{1,256}$/u;

const VIEWER =
  "viewer{login} repository(owner:$owner,name:$name){viewerPermission}";

/** Who `gh` reads as and what that account may do in the repository. */
export const ACCESS_QUERY = `query($owner:String!,$name:String!){${VIEWER}}`;

const PULL_FIELDS =
  "... on PullRequest{number title url updatedAt state isDraft reviewDecision mergeable author{login} commits(last:1){nodes{commit{statusCheckRollup{state}}}}}";
const ISSUE_FIELDS = `... on Issue{number title url updatedAt state author{login} labels(first:${String(LABEL_LIMIT)}){nodes{name}} assignees(first:${String(LABEL_LIMIT)}){nodes{login}} comments{totalCount}}`;

/** One search page with the access check in the same request, so a list never outlives the access that read it. */
const listQuery = (fields: string) =>
  `query($owner:String!,$name:String!,$q:String!,$first:Int!,$after:String){${VIEWER} search(query:$q,type:ISSUE,first:$first,after:$after){pageInfo{hasNextPage endCursor} nodes{${fields}}}}`;

export const PULL_REQUESTS_QUERY = listQuery(PULL_FIELDS);
export const ISSUES_QUERY = listQuery(ISSUE_FIELDS);
/** One pull request by number, with the same fields and the access check in the same request. */
export const PULL_REQUEST_QUERY = `query($owner:String!,$name:String!,$number:Int!){viewer{login} repository(owner:$owner,name:$name){viewerPermission pullRequest(number:$number){${PULL_FIELDS}}}}`;

export type ListFilter = {
  readonly afterCursor?: string | undefined;
  readonly draft?: boolean | undefined;
  readonly limit: number;
  readonly mine?: boolean | undefined;
  readonly state: "closed" | "open";
};

/**
 * The search a list page runs: the repository, the kind, the state, the
 * person's own items and drafts when asked, the last updated first. Every
 * part is a fixed word or the checked owner and name.
 */
export const searchQueryOf = (
  kind: "issue" | "pr",
  repository: string,
  filter: ListFilter,
): string =>
  [
    `repo:${repository}`,
    `is:${kind}`,
    `is:${filter.state}`,
    ...(filter.mine === true ? ["author:@me"] : []),
    ...(filter.draft === undefined ? [] : [`draft:${String(filter.draft)}`]),
    "sort:updated-desc",
  ].join(" ");

/** The variables of a list page; the cursor passes when there is one. */
export const listVariables = (
  name: { readonly name: string; readonly owner: string },
  search: string,
  filter: ListFilter,
): GhVariables => ({
  ...name,
  ...(filter.afterCursor === undefined ? {} : { after: filter.afterCursor }),
  first: Math.min(filter.limit, MAX_CODE_HOST_LIST_PAGE),
  q: search,
});

const viewerFields = {
  repository: Schema.NullOr(
    Schema.Struct({ viewerPermission: Schema.NullOr(Schema.String) }),
  ),
  viewer: Schema.Struct({ login: Schema.String }),
};
const accessBody = Schema.fromJsonString(
  Schema.Struct({ data: Schema.Struct(viewerFields) }),
);
const listBody = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      ...viewerFields,
      search: Schema.Struct({
        nodes: Schema.Array(Schema.Unknown),
        pageInfo: Schema.Struct({
          endCursor: Schema.NullOr(Schema.String),
          hasNextPage: Schema.Boolean,
        }),
      }),
    }),
  }),
);

/** Maps, so a value GitHub sends never reads an object's own members. */
const PERMISSIONS: ReadonlyMap<
  string,
  Extract<CodeHostAccess, { state: "connected" }>["permission"]
> = new Map([
  ["ADMIN", "admin"],
  ["MAINTAIN", "maintain"],
  ["READ", "read"],
  ["TRIAGE", "triage"],
  ["WRITE", "write"],
]);

type Viewer = Schema.Schema.Type<Schema.Struct<typeof viewerFields>>;

/** Connected with the permission GitHub names; a permission it does not name reads as no access. */
const accessOfViewer = (
  host: string,
  repository: string,
  { repository: found, viewer }: Viewer,
): CodeHostAccess => {
  const permission = PERMISSIONS.get(found?.viewerPermission ?? "");
  return permission === undefined
    ? refusedAccess("no_access", host, repository)
    : {
        host,
        permission,
        repository,
        state: "connected",
        viewer: viewer.login,
      };
};

/** The access an access read's body shows; none when the body is not one. */
export const accessOfBody = (
  host: string,
  repository: string,
  body: string,
): CodeHostAccess | undefined =>
  Option.getOrUndefined(
    Option.map(Schema.decodeUnknownOption(accessBody)(body), ({ data }) =>
      accessOfViewer(host, repository, data),
    ),
  );

/** Text a client may show: control characters as spaces, cut to the bound on a character. */
const shown = (text: string, maximumBytes: number): string =>
  Array.from(text, (character) =>
    hasControlCharacter(character) ? " " : character,
  )
    .reduce(
      ({ bytes, kept }, character) => {
        const next = bytes + utf8.encode(character).byteLength;
        return next > maximumBytes
          ? { bytes: Infinity, kept }
          : { bytes: next, kept: kept + character };
      },
      { bytes: 0, kept: "" },
    )
    .kept.trim();

const login = Schema.NullOr(Schema.Struct({ login: Schema.String }));
const common = {
  author: login,
  number: Schema.Number,
  title: Schema.String,
  updatedAt: Schema.String,
  url: Schema.String,
};
const pullNode = Schema.Struct({
  ...common,
  commits: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        commit: Schema.Struct({
          statusCheckRollup: Schema.NullOr(
            Schema.Struct({ state: Schema.String }),
          ),
        }),
      }),
    ),
  }),
  isDraft: Schema.Boolean,
  mergeable: Schema.String,
  reviewDecision: Schema.NullOr(Schema.String),
  state: Schema.String,
});
const issueNode = Schema.Struct({
  ...common,
  assignees: Schema.Struct({ nodes: Schema.Array(login) }),
  comments: Schema.Struct({ totalCount: Schema.Number }),
  labels: Schema.Struct({
    nodes: Schema.Array(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
  }),
  state: Schema.String,
});

const CHECKS: ReadonlyMap<string, CodeHostPullRequest["checks"]> = new Map([
  ["ERROR", "failing"],
  ["EXPECTED", "pending"],
  ["FAILURE", "failing"],
  ["PENDING", "pending"],
  ["SUCCESS", "passing"],
]);
const REVIEWS: ReadonlyMap<string, CodeHostPullRequest["review"]> = new Map([
  ["APPROVED", "approved"],
  ["CHANGES_REQUESTED", "changes_requested"],
  ["REVIEW_REQUIRED", "review_required"],
]);
const MERGEABLE: ReadonlyMap<string, CodeHostPullRequest["mergeable"]> =
  new Map([
    ["CONFLICTING", "conflicting"],
    ["MERGEABLE", "mergeable"],
  ]);

const commonOf = (node: Schema.Schema.Type<Schema.Struct<typeof common>>) => ({
  ...(node.author === null ? {} : { author: node.author.login }),
  number: node.number,
  title: shown(node.title, 1024),
  updatedAt: node.updatedAt,
  url: node.url,
});

/** A node GitHub gave as the protocol's pull request; none for one that does not pass the protocol's checks. */
const pullRequestOf = (node: unknown): CodeHostPullRequest | undefined =>
  Option.getOrUndefined(
    Option.flatMap(Schema.decodeUnknownOption(pullNode)(node), (pull) => {
      const rollup = pull.commits.nodes[0]?.commit.statusCheckRollup?.state;
      const checks = CHECKS.get(rollup ?? "");
      const mergeable = MERGEABLE.get(pull.mergeable);
      const review = REVIEWS.get(pull.reviewDecision ?? "");
      const parsed = codeHostPullRequestSchema.safeParse({
        ...commonOf(pull),
        ...(checks === undefined ? {} : { checks }),
        draft: pull.isDraft,
        ...(mergeable === undefined ? {} : { mergeable }),
        ...(review === undefined ? {} : { review }),
        state: pull.state.toLowerCase(),
      });
      return parsed.success ? Option.some(parsed.data) : Option.none();
    }),
  );

const issueOf = (node: unknown): CodeHostIssue | undefined =>
  Option.getOrUndefined(
    Option.flatMap(Schema.decodeUnknownOption(issueNode)(node), (issue) => {
      const parsed = codeHostIssueSchema.safeParse({
        ...commonOf(issue),
        assignees: issue.assignees.nodes.flatMap((entry) =>
          entry === null ? [] : [entry.login],
        ),
        comments: issue.comments.totalCount,
        labels: issue.labels.nodes
          .flatMap((entry) => (entry === null ? [] : [shown(entry.name, 255)]))
          .filter((name) => name.length > 0),
        state: issue.state.toLowerCase(),
      });
      return parsed.success ? Option.some(parsed.data) : Option.none();
    }),
  );

export type ListPage<TItem> = {
  readonly access: CodeHostAccess;
  readonly items: readonly TItem[];
  readonly nextCursor?: string;
};

const pageOf =
  <TItem>(itemOf: (node: unknown) => TItem | undefined) =>
  (
    host: string,
    repository: string,
    body: string,
  ): ListPage<TItem> | undefined =>
    Option.getOrUndefined(
      Option.map(Schema.decodeUnknownOption(listBody)(body), ({ data }) => {
        const access = accessOfViewer(host, repository, data);
        if (access.state !== "connected") return { access, items: [] };
        const { endCursor, hasNextPage } = data.search.pageInfo;
        return {
          access,
          items: data.search.nodes.flatMap((node) => {
            const item = itemOf(node);
            return item === undefined ? [] : [item];
          }),
          ...(hasNextPage && endCursor !== null && CURSOR.test(endCursor)
            ? { nextCursor: endCursor }
            : {}),
        };
      }),
    );

/** A pull request page's body as access and items; none when the body is not one. It leaves out each item that fails the protocol's checks. */
export const pullRequestPageOf = pageOf(pullRequestOf);

const pullRequestBody = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(
        Schema.Struct({
          pullRequest: Schema.NullOr(Schema.Unknown),
          viewerPermission: Schema.NullOr(Schema.String),
        }),
      ),
      viewer: viewerFields.viewer,
    }),
  }),
);

/** One pull request as the code host read it, with the access that read it. */
export type PullRequestRead = {
  readonly access: CodeHostAccess;
  readonly pullRequest?: CodeHostPullRequest;
};

/**
 * A pull request read's body as access and the pull request; none when the
 * body is not one. The read leaves out a pull request that fails the
 * protocol's checks and keeps the access, so the repository's lists stay
 * cached.
 */
export const pullRequestReadOf = (
  host: string,
  repository: string,
  body: string,
): PullRequestRead | undefined =>
  Option.getOrUndefined(
    Option.map(
      Schema.decodeUnknownOption(pullRequestBody)(body),
      ({ data }): PullRequestRead => {
        const access = accessOfViewer(host, repository, data);
        const pullRequest =
          access.state === "connected"
            ? pullRequestOf(data.repository?.pullRequest)
            : undefined;
        return pullRequest === undefined ? { access } : { access, pullRequest };
      },
    ),
  );
/** An issue page's body as access and items; none when the body is not one. */
export const issuePageOf = pageOf(issueOf);

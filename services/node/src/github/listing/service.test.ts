import { it } from "@effect/vitest";
import {
  workspaceCodeHostAccessShowResultSchema,
  workspaceCodeHostIssuesListResultSchema,
  workspaceCodeHostPullRequestsListResultSchema,
  type WorkspaceCodeHostShowResult,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeGithubHostClient } from "../host/index.js";
import { type GhAnswer, makeFakeGh } from "../testing/fake-gh.js";

import { makeCodeHostListing } from "./service.js";

const WORKSPACE = "workspace_app";
/** GitHub answers an absent value as JSON null. */
const NULL: unknown = JSON.parse("null");
const GITHUB: WorkspaceCodeHostShowResult = {
  host: "github.com",
  kind: "github",
  method: "workspace.code-host.show",
  remote: "origin",
  repository: "example-org/example-repo",
  workspaceId: WORKSPACE,
};

const viewer = (permission: unknown = "WRITE") => ({
  repository: { viewerPermission: permission },
  viewer: { login: "octo" },
});

const EMPTY_SEARCH = {
  nodes: [],
  pageInfo: { endCursor: NULL, hasNextPage: false },
};

const pullNode = (number: number, extra: Record<string, unknown> = {}) => ({
  author: { login: "octo" },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  isDraft: false,
  mergeable: "MERGEABLE",
  number,
  reviewDecision: "APPROVED",
  state: "OPEN",
  title: `Pull ${String(number)}`,
  updatedAt: "2026-12-04T09:00:00Z",
  url: `https://github.com/example-org/example-repo/pull/${String(number)}`,
  ...extra,
});

const issueNode = {
  assignees: { nodes: [{ login: "octo" }, NULL] },
  author: NULL,
  comments: { totalCount: 4 },
  labels: { nodes: [{ name: "bug" }, { name: "needs\u0007triage" }] },
  number: 9,
  state: "CLOSED",
  title: "Line\nbreak",
  updatedAt: "2026-12-04T09:00:00Z",
  url: "https://github.com/example-org/example-repo/issues/9",
};

const page = (nodes: readonly unknown[], endCursor: unknown = NULL) =>
  JSON.stringify({
    data: {
      ...viewer(),
      search: {
        nodes,
        pageInfo: { endCursor, hasNextPage: endCursor !== NULL },
      },
    },
  });

const ok = (stdout: string): GhAnswer => ({ exitCode: 0, stdout });

type Setup = {
  readonly codeHost?: WorkspaceCodeHostShowResult;
  readonly hostAuthority?: "disabled" | "enabled";
  readonly linked?: ReadonlyMap<number, string>;
};

const setup = ({
  codeHost = GITHUB,
  hostAuthority = "enabled",
  linked = new Map(),
}: Setup = {}) =>
  Effect.gen(function* () {
    const gh = makeFakeGh();
    const reader = yield* makeGithubHostClient({
      environment: { ["HOME"]: "/home/operator", ["PATH"]: "/usr/bin" },
      hostAuthority,
    }).pipe(Effect.provide(gh.layer));
    const lookups: (readonly (number | string)[])[] = [];
    const listing = yield* makeCodeHostListing({
      database: {
        linkedPrSessions: ({ numbers, workspaceId }) =>
          Effect.sync(() => {
            lookups.push([workspaceId, ...numbers]);
            return linked;
          }),
      },
      githubHost: reader,
      sessionWorktrees: { codeHost: () => Effect.succeed(codeHost) },
    });
    const graphqlRuns = () =>
      gh.runs.filter(({ args }) => args[1] === "graphql");
    return { gh, graphqlRuns, listing, lookups };
  });

/** Leaves the fake `gh` as it starts. */
const unchanged = (gh: ReturnType<typeof makeFakeGh>) => {
  expect(gh.runs).toEqual([]);
};

const pulls = { limit: 25, state: "open", workspaceId: WORKSPACE } as const;

describe("code host access", () => {
  it.effect("is connected with the repository's permission", () =>
    Effect.gen(function* () {
      const { gh, listing } = yield* setup();
      gh.state.graphql = () => ok(JSON.stringify({ data: viewer("MAINTAIN") }));
      const shown = yield* listing.accessShow({ workspaceId: WORKSPACE });
      expect(workspaceCodeHostAccessShowResultSchema.parse(shown)).toEqual({
        access: {
          host: "github.com",
          permission: "maintain",
          repository: "example-org/example-repo",
          state: "connected",
          viewer: "octo",
        },
        method: "workspace.code-host.access.show",
        observedAt: "1970-01-01T00:00:00.000Z",
        refreshing: false,
        workspaceId: WORKSPACE,
      });
    }),
  );

  const refusals: readonly (readonly [
    string,
    (gh: ReturnType<typeof makeFakeGh>) => void,
    Setup,
    string,
    string | undefined,
  ])[] = [
    [
      "gh is missing",
      (gh) => {
        gh.state.missing = true;
      },
      {},
      "gh_missing",
      undefined,
    ],
    [
      "gh is signed out",
      (gh) => {
        gh.state.graphql = () => ({ exitCode: 4, stderr: "gh auth login" });
      },
      {},
      "gh_signed_out",
      "gh auth login",
    ],
    [
      "GitHub refuses the sign-in",
      (gh) => {
        gh.state.graphql = () => ({
          exitCode: 1,
          stderr: "gh: Bad credentials (HTTP 401)",
        });
      },
      {},
      "gh_signed_out",
      "gh auth login",
    ],
    [
      "the repository is not found",
      (gh) => {
        gh.state.graphql = () => ({
          exitCode: 1,
          stderr: "gh: Could not resolve",
          stdout:
            '{"data":{"repository":null},"errors":[{"type":"NOT_FOUND"}]}',
        });
      },
      {},
      "no_access",
      "gh auth status",
    ],
    [
      "the repository is forbidden",
      (gh) => {
        gh.state.graphql = () => ({
          exitCode: 1,
          stderr: "gh: Forbidden (HTTP 403)",
        });
      },
      {},
      "no_access",
      "gh auth status",
    ],
    [
      "GitHub names no permission",
      (gh) => {
        gh.state.graphql = ({ query }) =>
          ok(
            JSON.stringify({
              data: {
                ...viewer(NULL),
                ...(query.includes("search") ? { search: EMPTY_SEARCH } : {}),
              },
            }),
          );
      },
      {},
      "no_access",
      "gh auth status",
    ],
    [
      "GitHub names a permission like an object member",
      (gh) => {
        gh.state.graphql = ({ query }) =>
          ok(
            JSON.stringify({
              data: {
                ...viewer("constructor"),
                ...(query.includes("search") ? { search: EMPTY_SEARCH } : {}),
              },
            }),
          );
      },
      {},
      "no_access",
      "gh auth status",
    ],
    [
      "host authority is off",
      unchanged,
      { hostAuthority: "disabled" },
      "host_authority_off",
      undefined,
    ],
    [
      "GitHub limits the rate",
      (gh) => {
        gh.state.graphql = () => ({
          exitCode: 1,
          stderr: "gh: You have exceeded a secondary rate limit. (HTTP 403)",
        });
      },
      {},
      "rate_limited",
      undefined,
    ],
    ["GitHub does not answer", unchanged, {}, "unavailable", undefined],
    [
      "gh answers a body that is not one",
      (gh) => {
        gh.state.graphql = () => ok("{}");
      },
      {},
      "unavailable",
      undefined,
    ],
  ];

  refusals.forEach(([name, arrange, input, state, command]) => {
    it.effect(`fails closed naming ${state} when ${name}`, () =>
      Effect.gen(function* () {
        const { gh, listing } = yield* setup(input);
        arrange(gh);
        const shown = yield* listing.accessShow({ workspaceId: WORKSPACE });
        expect(
          workspaceCodeHostAccessShowResultSchema.parse(shown).access,
        ).toMatchObject({
          host: "github.com",
          repository: "example-org/example-repo",
          state,
        });
        expect(
          "command" in shown.access ? shown.access.command : undefined,
        ).toBe(command);
        const listed = yield* listing.pullRequests(pulls);
        expect(listed.access.state).toBe(state);
        expect(listed.items).toEqual([]);
      }),
    );
  });

  it.effect(
    "answers a checkout without a remote, or with one off GitHub, without running gh",
    () =>
      Effect.gen(function* () {
        const none = yield* setup({
          codeHost: {
            kind: "unknown",
            method: "workspace.code-host.show",
            workspaceId: WORKSPACE,
          },
        });
        const other = yield* setup({
          codeHost: { ...GITHUB, host: "git.example.com", kind: "unknown" },
        });
        const nested = yield* setup({
          codeHost: { ...GITHUB, repository: "group/sub/repo" },
        });
        const states = yield* Effect.forEach(
          [none, other, nested],
          ({ listing }) =>
            Effect.map(listing.issues({ ...pulls, mine: true }), (listed) => {
              expect(
                workspaceCodeHostIssuesListResultSchema.safeParse(listed)
                  .success,
              ).toBe(true);
              return listed.access.state;
            }),
        );
        expect(states).toEqual(["no_remote", "not_supported", "not_supported"]);
        expect([none, other, nested].flatMap(({ gh }) => gh.runs)).toEqual([]);
      }),
  );
});

describe("code host lists", () => {
  it.effect("map each pull request and name the Session linked to it", () =>
    Effect.gen(function* () {
      const { gh, listing, lookups } = yield* setup({
        linked: new Map([[2, "session_two"]]),
      });
      gh.state.graphql = () =>
        ok(
          page(
            [
              pullNode(1, {
                isDraft: true,
                mergeable: "UNKNOWN",
                reviewDecision: NULL,
              }),
              pullNode(2, { state: "MERGED" }),
              pullNode(3, { url: "http://insecure.example.com/pull/3" }),
              {},
            ],
            "Y3Vyc29yOjI=",
          ),
        );
      const listed = yield* listing.pullRequests(pulls);
      expect(
        workspaceCodeHostPullRequestsListResultSchema.parse(listed),
      ).toMatchObject({
        items: [
          { checks: "failing", draft: true, number: 1, state: "open" },
          {
            checks: "failing",
            mergeable: "mergeable",
            number: 2,
            review: "approved",
            sessionId: "session_two",
            state: "merged",
          },
        ],
        nextCursor: "Y3Vyc29yOjI=",
      });
      expect(listed.items[0]).not.toHaveProperty("mergeable");
      expect(listed.items[0]).not.toHaveProperty("review");
      expect(lookups).toEqual([[WORKSPACE, 1, 2]]);
    }),
  );

  it.effect("map each issue, its labels, assignees and comments", () =>
    Effect.gen(function* () {
      const { gh, listing } = yield* setup();
      gh.state.graphql = () => ok(page([issueNode]));
      const listed = yield* listing.issues({ ...pulls, state: "closed" });
      expect(
        workspaceCodeHostIssuesListResultSchema.parse(listed).items,
      ).toEqual([
        {
          assignees: ["octo"],
          comments: 4,
          labels: ["bug", "needs triage"],
          number: 9,
          state: "closed",
          title: "Line break",
          updatedAt: "2026-12-04T09:00:00Z",
          url: "https://github.com/example-org/example-repo/issues/9",
        },
      ]);
    }),
  );

  it.effect(
    "search the repository with the filters asked, and pass the cursor",
    () =>
      Effect.gen(function* () {
        const { gh, listing } = yield* setup();
        const asked: Readonly<Record<string, string>>[] = [];
        gh.state.graphql = ({ variables }) => {
          asked.push(variables);
          return ok(page([]));
        };
        yield* listing.pullRequests({
          ...pulls,
          afterCursor: "Y3Vyc29yOjI=",
          draft: true,
          mine: true,
        });
        yield* listing.issues({ ...pulls, state: "closed" });
        expect(asked).toEqual([
          {
            after: "Y3Vyc29yOjI=",
            first: "25",
            name: "example-repo",
            owner: "example-org",
            q: "repo:example-org/example-repo is:pr is:open author:@me draft:true sort:updated-desc",
          },
          {
            first: "25",
            name: "example-repo",
            owner: "example-org",
            q: "repo:example-org/example-repo is:issue is:closed sort:updated-desc",
          },
        ]);
      }),
  );
});

describe("the code host cache", () => {
  it.effect("answers a fresh page from memory, without gh", () =>
    Effect.gen(function* () {
      const { gh, graphqlRuns, listing } = yield* setup();
      gh.state.graphql = () => ok(page([pullNode(1)]));
      yield* listing.pullRequests(pulls);
      yield* TestClock.adjust("29 seconds");
      const again = yield* listing.pullRequests(pulls);
      expect(graphqlRuns()).toHaveLength(1);
      expect(again).toMatchObject({
        observedAt: "1970-01-01T00:00:00.000Z",
        refreshing: false,
      });
      yield* listing.pullRequests({ ...pulls, state: "closed" });
      expect(graphqlRuns()).toHaveLength(2);
    }),
  );

  it.effect(
    "answers a stale page at once and reads again in the background",
    () =>
      Effect.gen(function* () {
        const { gh, graphqlRuns, listing } = yield* setup();
        gh.state.graphql = () => ok(page([pullNode(1)]));
        yield* listing.pullRequests(pulls);
        yield* TestClock.adjust("31 seconds");
        gh.state.graphql = () => ok(page([pullNode(1), pullNode(2)]));
        const stale = yield* listing.pullRequests(pulls);
        expect(stale).toMatchObject({
          observedAt: "1970-01-01T00:00:00.000Z",
          refreshing: true,
        });
        expect(stale.items).toHaveLength(1);
        yield* Effect.yieldNow;
        const fresh = yield* listing.pullRequests(pulls);
        expect(fresh).toMatchObject({
          observedAt: "1970-01-01T00:00:31.000Z",
          refreshing: false,
        });
        expect(fresh.items).toHaveLength(2);
        expect(graphqlRuns()).toHaveLength(2);
      }),
  );

  it.effect(
    "waits for a read when asked to refresh, or when the page is past the stale bound",
    () =>
      Effect.gen(function* () {
        const { gh, graphqlRuns, listing } = yield* setup();
        gh.state.graphql = () => ok(page([pullNode(1)]));
        yield* listing.pullRequests(pulls);
        gh.state.graphql = () => ok(page([pullNode(1), pullNode(2)]));
        const refreshed = yield* listing.pullRequests({
          ...pulls,
          refresh: true,
        });
        expect([refreshed.items.length, refreshed.refreshing]).toEqual([
          2,
          false,
        ]);
        yield* TestClock.adjust("301 seconds");
        gh.state.graphql = () => ok(page([]));
        const past = yield* listing.pullRequests(pulls);
        expect([past.items.length, past.observedAt]).toEqual([
          0,
          "1970-01-01T00:05:01.000Z",
        ]);
        expect(graphqlRuns()).toHaveLength(3);
      }),
  );

  it.effect("never runs two reads of one page at once", () =>
    Effect.gen(function* () {
      const { gh, graphqlRuns, listing } = yield* setup();
      gh.state.graphql = () => ok(page([pullNode(1)]));
      const both = yield* Effect.all(
        [
          listing.pullRequests(pulls),
          listing.pullRequests(pulls),
          listing.accessShow({ workspaceId: WORKSPACE }),
        ],
        { concurrency: "unbounded" },
      );
      expect(both.map(({ access }) => access.state)).toEqual([
        "connected",
        "connected",
        "connected",
      ]);
      expect(graphqlRuns()).toHaveLength(2);
    }),
  );

  it.effect(
    "keeps the older page when a refresh is rate limited, and says so",
    () =>
      Effect.gen(function* () {
        const { gh, graphqlRuns, listing } = yield* setup();
        gh.state.graphql = () => ok(page([pullNode(1)]));
        yield* listing.pullRequests(pulls);
        gh.state.graphql = () => ({
          exitCode: 1,
          stderr: "gh: You have exceeded a secondary rate limit. (HTTP 403)",
        });
        const kept = yield* listing.pullRequests({ ...pulls, refresh: true });
        expect(kept).toMatchObject({
          access: { state: "connected" },
          observedAt: "1970-01-01T00:00:00.000Z",
          refreshError: "rate_limited",
          refreshing: false,
        });
        expect(kept.items).toHaveLength(1);
        const runs = graphqlRuns().length;
        yield* listing.pullRequests({ ...pulls, refresh: true });
        expect(graphqlRuns()).toHaveLength(runs);
        const later = yield* listing.pullRequests(pulls);
        expect([later.items.length, later.refreshError]).toEqual([
          1,
          "rate_limited",
        ]);
      }),
  );

  it.effect("drops every list of the repository once any read is refused", () =>
    Effect.gen(function* () {
      const { gh, listing } = yield* setup();
      gh.state.graphql = ({ query }) =>
        ok(
          query.includes("search")
            ? page([pullNode(1)])
            : JSON.stringify({ data: viewer() }),
        );
      yield* listing.pullRequests(pulls);
      yield* listing.pullRequests({ ...pulls, state: "closed" });
      gh.state.graphql = () => ({ exitCode: 4, stderr: "gh auth login" });
      yield* listing.accessShow({ refresh: true, workspaceId: WORKSPACE });
      const lists = yield* Effect.all([
        listing.pullRequests(pulls),
        listing.pullRequests({ ...pulls, state: "closed" }),
      ]);
      expect(
        lists.map(({ access, items }) => [access.state, items.length]),
      ).toEqual([
        ["gh_signed_out", 0],
        ["gh_signed_out", 0],
      ]);
    }),
  );

  it.effect(
    "replaces a connected page when the sign-in is gone, failing closed",
    () =>
      Effect.gen(function* () {
        const { gh, listing } = yield* setup();
        gh.state.graphql = () => ok(page([pullNode(1)]));
        yield* listing.pullRequests(pulls);
        gh.state.graphql = () => ({ exitCode: 4, stderr: "gh auth login" });
        const gone = yield* listing.pullRequests({ ...pulls, refresh: true });
        expect([gone.access.state, gone.items]).toEqual(["gh_signed_out", []]);
        const after = yield* listing.pullRequests(pulls);
        expect([after.access.state, after.items]).toEqual([
          "gh_signed_out",
          [],
        ]);
      }),
  );

  it.effect(
    "starts at most 30 reads a minute for every repository together",
    () =>
      Effect.gen(function* () {
        const { gh, graphqlRuns, listing } = yield* setup();
        gh.state.graphql = () => ok(page([]));
        const answers = yield* Effect.forEach(
          Array.from({ length: 31 }, (_, index) => index + 1),
          (limit) => listing.pullRequests({ ...pulls, limit }),
        );
        expect(graphqlRuns()).toHaveLength(30);
        expect(answers.at(-1)).toMatchObject({
          access: { state: "rate_limited" },
          refreshError: "rate_limited",
        });
        yield* TestClock.adjust("60 seconds");
        yield* listing.pullRequests({ ...pulls, limit: 31 });
        expect(graphqlRuns()).toHaveLength(31);
      }),
  );
});

/** The body of a one-pull-request read. */
const pullBody = (pullRequest: unknown) =>
  JSON.stringify({
    data: {
      repository: { pullRequest, viewerPermission: "WRITE" },
      viewer: { login: "octo" },
    },
  });

describe("one linked pull request", () => {
  const target = { number: 12, repository: "example-org/example-repo" };

  it.effect(
    "reads its state and checks by number, then answers from the cache",
    () =>
      Effect.gen(function* () {
        const { gh, graphqlRuns, listing } = yield* setup();
        gh.state.graphql = () => ok(pullBody(pullNode(12)));
        const first = yield* listing.pullRequest(target);
        expect(first).toEqual({
          summary: {
            checks: "failing",
            draft: false,
            mergeable: "mergeable",
            observedAt: "1970-01-01T00:00:00.000Z",
            review: "approved",
            state: "open",
            title: "Pull 12",
            updatedAt: "2026-12-04T09:00:00Z",
            url: "https://github.com/example-org/example-repo/pull/12",
          },
        });
        expect(yield* listing.pullRequest(target)).toEqual(first);
        expect(graphqlRuns()).toHaveLength(1);
        expect(graphqlRuns()[0]?.args).toEqual(
          expect.arrayContaining([
            "owner=example-org",
            "name=example-repo",
            "number=12",
          ]),
        );
      }),
  );

  it.effect(
    "names why it has no summary: access, host authority, or a pull request GitHub gave in another shape",
    () =>
      Effect.gen(function* () {
        const refused = yield* setup();
        refused.gh.state.graphql = () => ({
          exitCode: 1,
          stderr: "gh: Could not resolve",
          stdout:
            '{"data":{"repository":{"pullRequest":null}},"errors":[{"type":"NOT_FOUND"}]}',
        });
        const off = yield* setup({ hostAuthority: "disabled" });
        const odd = yield* setup();
        odd.gh.state.graphql = () => ok(pullBody(pullNode(12, { title: "" })));
        expect(
          yield* Effect.all([
            refused.listing.pullRequest(target),
            off.listing.pullRequest(target),
            odd.listing.pullRequest(target),
          ]),
        ).toEqual([
          { summaryError: "no_access" },
          { summaryError: "host_authority_off" },
          { summaryError: "unavailable" },
        ]);
        unchanged(off.gh);
      }),
  );
});

import { Effect, Layer, Ref } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import type { GithubQuery } from "../../preview-shell/project-github";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import {
  PAGE_SIZE,
  readGithubAccess,
  readGithubList,
  readProjectWorkspace,
  refreshable,
} from "./programs";

const WORKSPACE_ID = `workspace_${"a".repeat(32)}`;
const OBSERVED_AT = "2026-12-04T09:00:00.000Z";
const URL = "https://github.com/example/app/pull/7";

const OPEN_PULL_REQUESTS: GithubQuery = {
  draft: "any",
  kind: "pull-requests",
  mine: false,
  state: "open",
};

const CONNECTED = {
  host: "github.com",
  permission: "write",
  repository: "example/app",
  state: "connected",
  viewer: "octo-cat",
} as const;

const freshness = { observedAt: OBSERVED_AT, refreshing: false };

const payloadOf = (sent: Sent): object => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  if (typeof payload !== "object" || payload === null)
    throw new Error("The page sent no payload.");
  return payload;
};

/** What the page asks the Node: the operation and its parameters, per request. */
const askedOf = (sent: readonly Sent[]) =>
  sent.map((each) => ({
    method: String(Reflect.get(payloadOf(each), "method")),
    parameters: Reflect.get(payloadOf(each), "parameters") as object,
  }));

/** A Node that answers the three code host reads as a connected repository with one pull request and one issue. */
const connectedNode = (sent: Sent) => {
  const method = String(Reflect.get(payloadOf(sent), "method"));
  if (method === "workspace.code-host.access.show")
    return succeeded(sent, {
      ...freshness,
      access: CONNECTED,
      method,
      workspaceId: WORKSPACE_ID,
    });
  if (method === "workspace.code-host.pull-requests.list")
    return succeeded(sent, {
      ...freshness,
      access: CONNECTED,
      items: [
        {
          author: "octo-cat",
          checks: "passing",
          draft: false,
          mergeable: "mergeable",
          number: 7,
          review: "approved",
          state: "open",
          title: "Fix the parser",
          updatedAt: OBSERVED_AT,
          url: URL,
        },
      ],
      method,
      nextCursor: "Y3Vyc29yOjE",
      workspaceId: WORKSPACE_ID,
    });
  return succeeded(sent, {
    ...freshness,
    access: CONNECTED,
    items: [
      {
        assignees: [],
        author: "octo-cat",
        comments: 2,
        labels: ["bug"],
        number: 8,
        state: "open",
        title: "Crash on start",
        updatedAt: OBSERVED_AT,
        url: "https://github.com/example/app/issues/8",
      },
    ],
    method,
    workspaceId: WORKSPACE_ID,
  });
};

const runOn = async <TValue, TFault>(
  program: Effect.Effect<TValue, TFault, Connection>,
  answer = connectedNode,
) => {
  const page = fakePage(answer);
  const value = await Effect.runPromise(
    program.pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  return { asked: askedOf(page.sent), value };
};

describe("the GitHub list read", () => {
  it("asks for the open pull requests of the Workspace, one page, nothing else", async () => {
    const { asked, value } = await runOn(
      readGithubList(WORKSPACE_ID, OPEN_PULL_REQUESTS),
    );
    expect(asked).toEqual([
      {
        method: "workspace.code-host.pull-requests.list",
        parameters: {
          limit: PAGE_SIZE,
          state: "open",
          workspaceId: WORKSPACE_ID,
        },
      },
    ]);
    expect(value.items.map(({ number }) => number)).toEqual([7]);
    expect(value.nextCursor).toBe("Y3Vyc29yOjE");
    expect(value.access.state).toBe("connected");
    expect(value.refreshing).toBe(false);
  });

  it("sends the filters: closed, mine and drafts only", async () => {
    const { asked } = await runOn(
      readGithubList(WORKSPACE_ID, {
        draft: "draft",
        kind: "pull-requests",
        mine: true,
        state: "closed",
      }),
    );
    expect(asked[0]?.parameters).toEqual({
      draft: true,
      limit: PAGE_SIZE,
      mine: true,
      state: "closed",
      workspaceId: WORKSPACE_ID,
    });
  });

  it("sends draft false for the ready ones", async () => {
    const { asked } = await runOn(
      readGithubList(WORKSPACE_ID, { ...OPEN_PULL_REQUESTS, draft: "ready" }),
    );
    expect(asked[0]?.parameters).toMatchObject({ draft: false });
  });

  it("asks the issues operation for issues, and never sends a draft filter to it", async () => {
    const { asked, value } = await runOn(
      readGithubList(WORKSPACE_ID, {
        draft: "draft",
        kind: "issues",
        mine: true,
        state: "open",
      }),
    );
    expect(asked).toEqual([
      {
        method: "workspace.code-host.issues.list",
        parameters: {
          limit: PAGE_SIZE,
          mine: true,
          state: "open",
          workspaceId: WORKSPACE_ID,
        },
      },
    ]);
    expect(value.items.map(({ number }) => number)).toEqual([8]);
    expect(value.nextCursor).toBeUndefined();
  });

  it("asks for the page after a cursor, and for a read of the host now", async () => {
    const { asked } = await runOn(
      readGithubList(WORKSPACE_ID, OPEN_PULL_REQUESTS, {
        afterCursor: "Y3Vyc29yOjE",
        refresh: true,
      }),
    );
    expect(asked[0]?.parameters).toEqual({
      afterCursor: "Y3Vyc29yOjE",
      limit: PAGE_SIZE,
      refresh: true,
      state: "open",
      workspaceId: WORKSPACE_ID,
    });
  });

  it("fails with the page's word for a Node that refuses the read", async () => {
    const page = fakePage((sent) =>
      failedWith(
        sent,
        { code: "role_denied", message: "The reader role may not do this." },
        403,
      ),
    );
    const fault = await Effect.runPromise(
      readGithubList(WORKSPACE_ID, OPEN_PULL_REQUESTS).pipe(
        Effect.flip,
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(fault).toBe("denied");
  });
});

describe("the GitHub access read", () => {
  it("asks for the Workspace's access, and for a read of the host now on a refresh", async () => {
    const plain = await runOn(readGithubAccess(WORKSPACE_ID));
    expect(plain.asked).toEqual([
      {
        method: "workspace.code-host.access.show",
        parameters: { workspaceId: WORKSPACE_ID },
      },
    ]);
    expect(plain.value.access).toEqual(CONNECTED);
    const forced = await runOn(readGithubAccess(WORKSPACE_ID, true));
    expect(forced.asked[0]?.parameters).toEqual({
      refresh: true,
      workspaceId: WORKSPACE_ID,
    });
  });

  it("answers a refused access as the state and its fix", async () => {
    const signedOut = {
      command: "gh auth login",
      host: "github.com",
      reason: "gh has no sign-in to github.com.",
      repository: "example/app",
      state: "gh_signed_out",
    };
    const { value } = await runOn(readGithubAccess(WORKSPACE_ID), (sent) =>
      succeeded(sent, {
        ...freshness,
        access: signedOut,
        method: "workspace.code-host.access.show",
        workspaceId: WORKSPACE_ID,
      }),
    );
    expect(value.access).toEqual(signedOut);
  });
});

describe("a manual refresh", () => {
  it("forces the next read alone: the read after it comes from the Node's cache again", async () => {
    const forced = Ref.makeUnsafe(false);
    const read = refreshable(forced, (refresh) =>
      readGithubList(WORKSPACE_ID, OPEN_PULL_REQUESTS, { refresh }),
    );
    const page = fakePage(connectedNode);
    const run = () =>
      Effect.runPromise(
        read.pipe(
          Effect.provide(
            Layer.succeed(Connection, makeConnection(page.platform)),
          ),
        ),
      );
    await run();
    Effect.runSync(Ref.set(forced, true));
    await run();
    await run();
    expect(askedOf(page.sent).map(({ parameters }) => parameters)).toEqual([
      { limit: PAGE_SIZE, state: "open", workspaceId: WORKSPACE_ID },
      {
        limit: PAGE_SIZE,
        refresh: true,
        state: "open",
        workspaceId: WORKSPACE_ID,
      },
      { limit: PAGE_SIZE, state: "open", workspaceId: WORKSPACE_ID },
    ]);
  });
});

const PROJECT_ID = `project_${"b".repeat(32)}`;

const workspaceOf = (
  id: string,
  kind: "git-worktree" | "local-main",
  state: "failed" | "ready" = "ready",
) => ({
  createdAt: OBSERVED_AT,
  id: `workspace_${id.repeat(32)}`,
  kind,
  name: kind === "local-main" ? "main" : `worktree-${id}`,
  projectId: PROJECT_ID,
  revision: "1",
  schemaVersion: 1,
  state,
  updatedAt: OBSERVED_AT,
});

/** A Node that lists the Project's Workspaces as `items`. */
const listing = (items: readonly object[]) => (sent: Sent) =>
  succeeded(sent, { items, method: "workspace.list" });

describe("the Project's Workspace read", () => {
  it("names the Project's main checkout, even after a worktree in the list", async () => {
    const { asked, value } = await runOn(
      readProjectWorkspace(PROJECT_ID),
      listing([
        workspaceOf("c", "git-worktree"),
        workspaceOf("d", "local-main"),
      ]),
    );
    expect(asked).toEqual([
      {
        method: "workspace.list",
        parameters: { limit: 100, projectId: PROJECT_ID },
      },
    ]);
    expect(value).toBe(`workspace_${"d".repeat(32)}`);
  });

  it("names no Workspace when none of the Project's is ready", async () => {
    const { value } = await runOn(
      readProjectWorkspace(PROJECT_ID),
      listing([workspaceOf("d", "local-main", "failed")]),
    );
    expect(value).toBeUndefined();
  });
});

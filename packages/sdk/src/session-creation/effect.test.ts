import assert from "node:assert/strict";
import test from "node:test";

import {
  SESSION_DEFAULT_STALE_ERROR_CODE,
  type SessionCreateParameters,
  type SessionDefaultsShowParameters,
  type SessionDefaultsShowResult,
  sessionDefaultsShowResultSchema,
  type Workspace,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  MaiaClientError,
  planSessionCreation,
  type SessionCreationInput,
} from "../index.js";

import {
  planSessionCreationWith,
  type SessionCreationEffectClient,
} from "./effect.js";

const at = "2026-11-29T12:00:00.000Z";

const workspace = (
  id: string,
  kind: Workspace["kind"] = "git-worktree",
): Workspace => ({
  createdAt: at,
  id,
  kind,
  name: id,
  projectId: "project_app",
  revision: "1",
  schemaVersion: 1,
  state: "ready",
  updatedAt: at,
});

const stale = () =>
  new MaiaClientError("remote_error", "Stale.", {
    remoteError: {
      code: SESSION_DEFAULT_STALE_ERROR_CODE,
      message: "Stale.",
      retryable: false,
    },
  });

/**
 * A Node in memory that keeps, as the real one does, the last executor a
 * create bound in its one Project; a removed account makes that default
 * stale.
 */
const makeNode = () => {
  const reads: SessionDefaultsShowParameters[] = [];
  const removed = new Set<string>();
  let last: SessionDefaultsShowResult["executor"];
  const show = (
    parameters: SessionDefaultsShowParameters,
  ): SessionDefaultsShowResult => {
    reads.push(parameters);
    if (last !== undefined && removed.has(last.connectionId)) throw stale();
    return sessionDefaultsShowResultSchema.parse({
      ...(last === undefined ? {} : { executor: last }),
      method: "session.defaults.show",
      projectId: "project_app",
    });
  };
  const client: SessionCreationEffectClient = {
    call: (method, parameters) =>
      method === "session.defaults.show"
        ? Effect.try({
            catch: (error) =>
              error instanceof MaiaClientError
                ? error
                : new MaiaClientError("transport_failure", "Unexpected."),
            try: () =>
              show(parameters as SessionDefaultsShowParameters) as never,
          })
        : Effect.die(new Error(`Unexpected ${method}.`)),
    createSession: () => Effect.die(new Error("Unused.")),
    getReceipt: () => Effect.die(new Error("Unused.")),
    listWorkspaces: () =>
      Effect.succeed(
        workspaceListResultSchema.parse({
          items: [
            workspace("workspace_main", "local-main"),
            workspace("workspace_feature"),
          ],
          method: "workspace.list",
        }),
      ),
    sendTurn: () => Effect.die(new Error("Unused.")),
    showSession: () => Effect.die(new Error("Unused.")),
    startSession: () => Effect.die(new Error("Unused.")),
  };
  /** What the Node stores after a create that bound an account. */
  const created = (
    selection: Pick<
      SessionCreateParameters,
      "connectionId" | "effort" | "executor"
    >,
  ) => {
    const { connectionId, effort, executor } = selection;
    if (connectionId === undefined || executor === undefined) return;
    last = {
      connectionId,
      kind: executor,
      ...(effort === undefined ? {} : { effort }),
    };
  };
  return { client, created, reads, removed };
};

const ids = () => {
  let next = 0;
  return (prefix: "command" | "request") =>
    Effect.sync(() => {
      next += 1;
      return `${prefix}_${String(next)}`;
    });
};

const plan = (
  node: ReturnType<typeof makeNode>,
  input: Omit<SessionCreationInput, "split" | "text">,
) =>
  Effect.runPromise(
    planSessionCreationWith(
      node.client,
      { ...input, split: "whole", text: "Fix the build." },
      ids(),
    ),
  );

void test("a create with no selection runs as before until the person has a last-used executor", async () => {
  const node = makeNode();
  const first = await plan(node, {
    defaults: true,
    session: { title: "Build" },
    workspaceId: "workspace_feature",
  });
  assert.equal(first.workspaceId, "workspace_feature");
  assert.deepEqual(first.session, { title: "Build" });
  assert.deepEqual(node.reads, [{ workspaceId: "workspace_feature" }]);
});

void test("the next create with no selection takes the last-used harness, account and effort", async () => {
  const node = makeNode();
  node.created({
    connectionId: "connection_codex",
    effort: "high",
    executor: "codex-cli",
  });
  const remembered = await plan(node, {
    defaults: true,
    session: { title: "Build" },
    workspaceId: "workspace_main",
  });
  assert.deepEqual(remembered.session, {
    connectionId: "connection_codex",
    effort: "high",
    executor: "codex-cli",
    title: "Build",
  });
  const byProject = await plan(node, {
    defaults: true,
    projectId: "project_app",
    session: {},
  });
  assert.equal(byProject.workspaceId, "workspace_main");
  assert.equal(byProject.session.connectionId, "connection_codex");
  assert.deepEqual(node.reads.at(-1), { projectId: "project_app" });
});

void test("a named option wins over the default, and a named harness asks for none", async () => {
  const node = makeNode();
  node.created({
    connectionId: "connection_codex",
    effort: "high",
    executor: "codex-cli",
  });
  const effort = await plan(node, {
    defaults: true,
    session: { effort: "low" },
    workspaceId: "workspace_main",
  });
  assert.equal(effort.session.effort, "low");
  assert.equal(effort.session.connectionId, "connection_codex");
  const reads = node.reads.length;
  const harness = await plan(node, {
    defaults: true,
    session: { executor: "claude-code" },
    workspaceId: "workspace_main",
  });
  assert.deepEqual(harness.session, { executor: "claude-code" });
  const unasked = await plan(node, {
    session: {},
    workspaceId: "workspace_main",
  });
  assert.deepEqual(unasked.session, {});
  assert.equal(node.reads.length, reads);
});

void test("a stale default is refused, never replaced by another account", async () => {
  const node = makeNode();
  node.created({ connectionId: "connection_gone", executor: "codex-cli" });
  node.removed.add("connection_gone");
  await assert.rejects(
    plan(node, { defaults: true, session: {}, workspaceId: "workspace_main" }),
    (error) =>
      error instanceof MaiaClientError &&
      error.remoteError?.code === SESSION_DEFAULT_STALE_ERROR_CODE,
  );
});

void test("an effort or model with no default to apply it to is refused before any create", async () => {
  await assert.rejects(
    plan(makeNode(), {
      defaults: true,
      session: { effort: "high" },
      workspaceId: "workspace_main",
    }),
    (error) =>
      error instanceof MaiaClientError &&
      error.code === "invalid_request" &&
      error.message.includes("no last-used harness"),
  );
});

void test("a worktree with no default harness to code in is refused before any create", async () => {
  await assert.rejects(
    plan(makeNode(), {
      defaults: true,
      session: { worktree: { baseRef: "HEAD" } },
      workspaceId: "workspace_main",
    }),
    (error) =>
      error instanceof MaiaClientError &&
      error.code === "invalid_request" &&
      error.message.includes("no last-used harness"),
  );
});

void test("a Promise client, which has no typed call here, refuses a batch that asks for the default", async () => {
  await assert.rejects(
    planSessionCreation(
      {
        createSession: () => Promise.reject(new Error("Unused.")),
        getReceipt: () => Promise.reject(new Error("Unused.")),
        listWorkspaces: () => Promise.reject(new Error("Unused.")),
        sendTurn: () => Promise.reject(new Error("Unused.")),
        showSession: () => Promise.reject(new Error("Unused.")),
        startSession: () => Promise.reject(new Error("Unused.")),
      },
      {
        defaults: true,
        session: {},
        split: "whole",
        text: "Go.",
        workspaceId: "workspace_main",
      },
      { newId: (prefix) => `${prefix}_1` },
    ),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_request",
  );
});

void test("a Project's Workspace past the first page of its list is found by its ID", async () => {
  const asked: (string | undefined)[] = [];
  const first = Array.from({ length: 100 }, (_, index) =>
    workspace(`workspace_${String(index).padStart(3, "0")}`),
  );
  const node = makeNode();
  const client: SessionCreationEffectClient = {
    ...node.client,
    listWorkspaces: (parameters) => {
      asked.push(parameters.afterCursor);
      return Effect.succeed(
        workspaceListResultSchema.parse(
          parameters.afterCursor === "100"
            ? {
                items: [workspace("workspace_late")],
                method: "workspace.list",
              }
            : { items: first, method: "workspace.list", nextCursor: "100" },
        ),
      );
    },
  };
  const planned = await Effect.runPromise(
    planSessionCreationWith(
      client,
      {
        projectId: "project_app",
        session: {},
        split: "whole",
        text: "Fix the build.",
        workspaceId: "workspace_late",
      },
      ids(),
    ),
  );
  assert.equal(planned.workspaceId, "workspace_late");
  assert.deepEqual(asked, ["0", "100"]);
});

void test("a Project with no ready Workspace is refused without naming an ID the caller never gave", async () => {
  const node = makeNode();
  const client: SessionCreationEffectClient = {
    ...node.client,
    listWorkspaces: () =>
      Effect.succeed(
        workspaceListResultSchema.parse({
          items: [],
          method: "workspace.list",
        }),
      ),
  };
  /** @param input the Project, and the Workspace the caller names, if any */
  const refusal = (input: Pick<SessionCreationInput, "workspaceId">) =>
    Effect.runPromise(
      Effect.flip(
        planSessionCreationWith(
          client,
          {
            projectId: "project_app",
            session: {},
            split: "whole",
            text: "Fix the build.",
            ...input,
          },
          ids(),
        ),
      ),
    );
  const unnamed = await refusal({});
  assert.ok(unnamed instanceof MaiaClientError);
  assert.equal(
    unnamed.message,
    "The Project has no ready execution Workspace.",
  );
  const named = await refusal({ workspaceId: "workspace_gone" });
  assert.ok(named instanceof MaiaClientError);
  assert.equal(
    named.message,
    "The Project has no ready execution Workspace by that ID.",
  );
});

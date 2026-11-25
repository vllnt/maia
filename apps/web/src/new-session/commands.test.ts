import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, FAULT_MESSAGES, makeConnection } from "../connection";
import { failedWith, fakePage, listed, type Sent } from "../testing/fake-page";

import { attemptFor, createSession, NO_WORKSPACE } from "./commands";

const AT = "2026-11-23T08:00:00.000Z";

const workspace = (
  id: string,
  kind: "git-worktree" | "local-main",
  state = "ready",
) => ({
  createdAt: AT,
  id,
  kind,
  name: id,
  projectId: "project_one",
  revision: "1",
  schemaVersion: 1,
  state,
  updatedAt: AT,
});

const methodOf = (sent: Sent): unknown =>
  Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "method");

/** A Node that lists `workspaces`, then refuses the create with its own words. */
const node = (workspaces: readonly object[]) =>
  fakePage((sent) =>
    methodOf(sent) === "workspace.list"
      ? listed(sent, "workspace.list", workspaces)
      : failedWith(
          sent,
          {
            code: "command_not_implemented",
            message: "The harness-a executor is not registered on this node.",
          },
          404,
        ),
  );

const run = (page: ReturnType<typeof fakePage>, commandId = "command_one") =>
  Effect.runPromise(
    createSession(
      { executor: "harness-a", projectId: "project_one", title: "Fix" },
      commandId,
    ).pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );

const parametersOf = (sent: Sent | undefined): unknown =>
  Reflect.get(
    Reflect.get(JSON.parse(sent?.body ?? "{}"), "payload"),
    "parameters",
  );

describe("creating a Session", () => {
  it("reads the Project's Workspaces, then creates in the ready main one under the command ID", async () => {
    const page = node([
      workspace("workspace_tree", "git-worktree"),
      workspace("workspace_gone", "local-main", "removing"),
      workspace("workspace_main", "local-main"),
    ]);
    const failure = await run(page);
    expect(page.sent.map(methodOf)).toStrictEqual([
      "workspace.list",
      "session.create",
    ]);
    expect(parametersOf(page.sent[0])).toMatchObject({
      projectId: "project_one",
    });
    expect(parametersOf(page.sent[1])).toStrictEqual({
      commandId: "command_one",
      executor: "harness-a",
      expectedRevision: "0",
      title: "Fix",
      workspaceId: "workspace_main",
    });
    expect(failure.text).toBe(
      "The harness-a executor is not registered on this node.",
    );
  });

  it("sends a retry under the same command ID", async () => {
    const page = node([workspace("workspace_main", "local-main")]);
    await run(page, "command_retry");
    await run(page, "command_retry");
    const creates = page.sent.filter(
      (sent) => methodOf(sent) === "session.create",
    );
    expect(creates.map(parametersOf)).toMatchObject([
      { commandId: "command_retry" },
      { commandId: "command_retry" },
    ]);
  });

  it("says so and creates nothing when the Project has no ready Workspace", async () => {
    const page = node([workspace("workspace_gone", "local-main", "failed")]);
    const failure = await run(page);
    expect(failure.text).toBe(NO_WORKSPACE);
    expect(page.sent.map(methodOf)).toStrictEqual(["workspace.list"]);
  });

  it("shows the read's fault when the Node refuses the Workspace list", async () => {
    const failure = await run(
      fakePage((sent) =>
        failedWith(
          sent,
          { code: "role_denied", message: "The reader role may not do this." },
          403,
        ),
      ),
    );
    expect(failure.text).toBe(FAULT_MESSAGES.denied);
  });
});

describe("the attempt of a send", () => {
  const request = { projectId: "project_one" };

  it("keeps the command ID it is given", async () => {
    const attempt = await Effect.runPromise(
      attemptFor(request, "command_kept"),
    );
    expect(attempt).toStrictEqual({ commandId: "command_kept", request });
  });

  it("mints a fresh command ID otherwise", async () => {
    const first = await Effect.runPromise(attemptFor(request));
    const second = await Effect.runPromise(attemptFor(request));
    expect(first.commandId).toMatch(/^command_[0-9a-f]{32}$/u);
    expect(second.commandId).not.toBe(first.commandId);
  });
});

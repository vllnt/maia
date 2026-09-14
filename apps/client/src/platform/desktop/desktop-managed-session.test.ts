import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect } from "effect";

import { makeDesktopManagedSessionReads } from "./desktop-managed-session.ts";
import type { DesktopTerminalInvoke } from "./desktop-terminal.ts";

const at = "2026-08-09T20:00:00.000Z";
const session = (
  state: string,
  id = "session_1",
  workspaceId = "workspace_1",
) => ({
  createdAt: at,
  id,
  projectId: "project_1",
  revision: "1",
  schemaVersion: 4,
  state,
  updatedAt: at,
  workspaceId,
  workspaceRevision: "1",
});
const context = {
  context: {
    contextRevision: "1",
    schemaVersion: 1,
    systemPromptInput: {
      contextRevision: "1",
      focus: { projectId: "project_1", repositoryId: "repository_1" },
      members: [
        {
          projectId: "project_1",
          projectRevision: "1",
          repositoryId: "repository_1",
          repositoryRevision: "1",
        },
      ],
      schemaVersion: 1,
      workspaceId: "workspace_1",
      workspaceRevision: "1",
    },
    updatedAt: at,
    workspaceId: "workspace_1",
    workspaceRevision: "1",
  },
  method: "workspace.context.show",
  workspace: {
    createdAt: at,
    id: "workspace_1",
    kind: "local-main",
    name: "main",
    projectId: "project_1",
    revision: "1",
    schemaVersion: 1,
    state: "ready",
    updatedAt: at,
  },
};

const fixture = (result: unknown, fail = false, changed = false) => {
  const methods: string[] = [];
  const invoke: DesktopTerminalInvoke = <T>(
    _command: string,
    parameters: Record<string, unknown>,
  ) => {
    const envelope = parameters.envelope as {
      messageId: string;
      payload: { method: string; parameters: unknown };
    };
    methods.push(envelope.payload.method);
    if (fail) return Promise.reject(new Error("credential_invalid"));
    if (envelope.payload.method === "session.list")
      assert.deepEqual(envelope.payload.parameters, {
        afterCursor: "0",
        limit: 100,
        projectId: "project_1",
      });
    const currentContext =
      changed && methods.length === 3
        ? {
            ...context,
            context: {
              ...context.context,
              contextRevision: "2",
              systemPromptInput: {
                ...context.context.systemPromptInput,
                contextRevision: "2",
              },
            },
          }
        : context;
    return Promise.resolve({
      correlationId: envelope.messageId,
      kind: "response",
      messageId: `response_${methods.length}`,
      payload: {
        ok: true,
        result:
          envelope.payload.method === "workspace.context.show"
            ? currentContext
            : result,
      },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    } as T);
  };
  return { methods, reads: makeDesktopManagedSessionReads(invoke) };
};

void test("managed list preserves Node states and filters other Workspaces without selecting", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const states = ["idle", "running", "recovering", "failed", "stopped"];
      const { methods, reads } = fixture({
        items: [
          ...states.map((state, index) => session(state, `session_${index}`)),
          session("running", "session_other", "workspace_other"),
        ],
        method: "session.list",
      });
      const page = yield* reads.list();
      assert.deepEqual(
        page.items.map((item) => item.state),
        states,
      );
      assert.deepEqual(methods, [
        "workspace.context.show",
        "session.list",
        "workspace.context.show",
      ]);
    }),
  ));

void test("managed reads reject changed context and wrong-project pages", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const changed = fixture(
        { method: "session.show", session: session("running") },
        false,
        true,
      );
      assert.equal(
        (yield* Effect.exit(changed.reads.show("session_1")))._tag,
        "Failure",
      );
      const wrong = fixture({
        items: [{ ...session("running"), projectId: "project_other" }],
        method: "session.list",
      });
      assert.equal((yield* Effect.exit(wrong.reads.list()))._tag, "Failure");
    }),
  ));

void test("managed exact read returns authoritative status only", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { reads } = fixture({
        method: "session.show",
        session: session("recovering"),
      });
      assert.equal(
        (yield* reads.show("session_1")).session.state,
        "recovering",
      );
    }),
  ));

void test("managed reads fail closed for wrong identity, Workspace, project, malformed state and credentials", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          session("running", "session_wrong"),
          session("running", "session_1", "workspace_other"),
          { ...session("running"), projectId: "project_other" },
          session("invented"),
        ],
        (item) =>
          Effect.gen(function* () {
            const { reads } = fixture({
              method: "session.show",
              session: item,
            });
            assert.equal(
              (yield* Effect.exit(reads.show("session_1")))._tag,
              "Failure",
            );
          }),
      );
      const { methods, reads } = fixture({}, true);
      assert.equal((yield* Effect.exit(reads.list()))._tag, "Failure");
      assert.deepEqual(methods, ["workspace.context.show"]);
    }),
  ));

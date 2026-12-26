import { it as effectIt } from "@effect/vitest";
import { type Session, sessionSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { ExecutorRuntimeService } from "../../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../../harness/registry/index.js";
import {
  steerUnsupported,
  testExecutorRegistry,
  testRegistration,
} from "../../../testing/fake-runtimes/index.js";
import { forkBinding } from "../index.js";

import { forkDigest } from "./fork.js";

describe("fork digest", () => {
  const bound = {
    commandId: "command_fork",
    expectedRevision: "3",
    sessionId: "session_source",
    turnId: "turn_two",
  };

  it("binds whether the fork reruns its turn and the edited text", () => {
    const digests = [
      forkDigest("actor_a", bound),
      forkDigest("actor_a", { ...bound, rerun: {} }),
      forkDigest("actor_a", { ...bound, rerun: { text: "edited" } }),
      forkDigest("actor_a", { ...bound, rerun: { text: "edited again" } }),
    ];

    expect(new Set(digests).size).toBe(4);
  });
});

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A fork test never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};
const registry = testExecutorRegistry({ ["test-echo"]: runtime });

const source = (extra: Record<string, unknown> = {}): Session =>
  sessionSchema.parse({
    createdAt: "2026-10-31T08:00:00.000Z",
    executor: { connectionId: "connection_a", kind: "test-echo" },
    id: "session_source",
    projectId: "project_a",
    revision: "3",
    schemaVersion: 4,
    state: "running",
    updatedAt: "2026-10-31T08:00:00.000Z",
    workspaceId: "workspace_a",
    workspaceRevision: "1",
    ...extra,
  });
const worktree = {
  baseRef: "main",
  baseRevision: "a".repeat(40),
  branch: "maia/workspace_a",
  setup: "none",
  state: "active",
};
const refusal = (executors: typeof registry | undefined, session: Session) =>
  Effect.flip(forkBinding(executors, session));

describe("fork binding", () => {
  effectIt.effect(
    "takes the context handoff on an executor with turnStart",
    () =>
      Effect.gen(function* () {
        const bound = yield* forkBinding(registry, source());

        expect(bound.path).toBe("context-handoff");
        expect(bound.executor.connectionId).toBe("connection_a");
      }),
  );

  effectIt.effect(
    "takes the same path for a coding Session, whose worktree the fork cuts anew",
    () =>
      Effect.gen(function* () {
        const bound = yield* forkBinding(registry, source({ worktree }));

        expect(bound.path).toBe("context-handoff");
      }),
  );

  effectIt.effect(
    "refuses a host-authority Session and one with no executor",
    () =>
      Effect.gen(function* () {
        expect(
          yield* refusal(registry, source({ containment: "none" })),
        ).toMatchObject({
          code: "command_not_implemented",
          message: "A host-authority Session cannot be forked or switched.",
        });
        expect(
          yield* refusal(registry, source({ executor: undefined })),
        ).toMatchObject({ code: "command_not_implemented" });
      }),
  );

  effectIt.effect(
    "fails naming the executor when the registry does not hold it",
    () =>
      Effect.gen(function* () {
        expect(
          yield* refusal(testExecutorRegistry({ other: runtime }), source()),
        ).toMatchObject({
          message: "The test-echo executor is not registered on this node.",
        });
      }),
  );

  effectIt.effect(
    "lays a switch target over the Session's binding and takes the fork path of the successor's executor",
    () =>
      Effect.gen(function* () {
        const bound = yield* forkBinding(registry, source(), {
          connectionId: "connection_b",
        });

        expect(bound.executor).toEqual({
          connectionId: "connection_b",
          kind: "test-echo",
        });
        expect(bound.path).toBe("context-handoff");
      }),
  );

  effectIt.effect(
    "refuses a switch to an executor that cannot start a turn, naming the executor and the capability",
    () =>
      Effect.gen(function* () {
        const mixed = yield* makeExecutorRegistry([
          testRegistration("test-echo", runtime),
          testRegistration("test-bare", runtime, {}),
        ]);

        const refused = yield* Effect.flip(
          forkBinding(mixed, source(), { executor: "test-bare" }),
        );

        expect(refused.code).toBe("command_not_implemented");
        expect(refused.message).toContain("The test-bare executor");
        expect(refused.message).toContain("cannot fork");
        expect(refused.message).toContain("turnStart");
      }),
  );

  effectIt.effect(
    "refuses a switch that leaves the Session where it runs",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          forkBinding(registry, source(), { connectionId: "connection_a" }),
        );

        expect(refused).toMatchObject({
          code: "storage_conflict",
          message:
            "The Session already runs on that executor, connection and model.",
        });
      }),
  );

  effectIt.effect(
    "refuses to switch a coding Session, whose worktree stays with it",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          forkBinding(registry, source({ worktree }), {
            connectionId: "connection_b",
          }),
        );

        expect(refused).toMatchObject({
          code: "command_not_implemented",
          message: expect.stringContaining(
            "A coding Session cannot be switched",
          ),
        });
      }),
  );

  effectIt.effect(
    "names the in-place change when a coding Session's switch is refused",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          forkBinding(registry, source({ worktree }), { model: "model_b" }),
        );

        expect(refused.message).toContain(
          "maia session set session_source --model <id> --effort <level> --expected-revision <revision>",
        );
      }),
  );
});

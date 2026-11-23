import { it as effectIt } from "@effect/vitest";
import {
  MAX_TURN_INPUT_BYTES,
  type Session,
  sessionSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import {
  steerUnsupported,
  testExecutorRegistry,
  testRegistration,
} from "../../testing/executor-registry.js";

import { FORK_HANDOFF_TURN_LIMIT, forkHandoff } from "./fork.js";
import { forkBinding } from "./requests.js";

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const turn = (label: string, size = 20) => ({
  inputText: `ask ${label}`,
  responseText: `${label} `.repeat(size).trim(),
});

describe("fork handoff", () => {
  it("names the source and lists its turns oldest first", () => {
    const text = forkHandoff("session_source", [turn("one"), turn("two")]);

    expect(
      text.startsWith("Context handoff from Session session_source."),
    ).toBe(true);
    expect(text).not.toContain("Truncated");
    expect(text.indexOf("ask one")).toBeLessThan(text.indexOf("ask two"));
    expect(text).toContain("User:\nask one\n\nAssistant:\none one");
  });

  it("keeps the newest text within one turn input and says it left older text out", () => {
    const turns = Array.from({ length: 30 }, (_, index) =>
      turn(`t${String(index)}`, 200),
    );
    const text = forkHandoff("session_source", turns);

    expect(bytes(text)).toBeLessThanOrEqual(MAX_TURN_INPUT_BYTES);
    expect(text).toContain(
      "[Truncated to fit 16 KiB: older text is left out.]",
    );
    expect(text).toContain("ask t29");
    expect(text).not.toContain("ask t0\n");
    const kept = turns.filter(({ inputText }) =>
      text.includes(`User:\n${inputText}\n\n`),
    );
    expect(kept.at(-1)).toBe(turns.at(-1));
    expect(kept.length).toBeGreaterThan(1);
    expect(kept).toEqual(turns.slice(-kept.length));
  });

  it("cuts a newest turn that alone exceeds the bound at a character boundary, keeping its end", () => {
    const text = forkHandoff("session_source", [
      { inputText: "short", responseText: `${"é".repeat(20_000)}the end` },
    ]);

    expect(bytes(text)).toBeLessThanOrEqual(MAX_TURN_INPUT_BYTES);
    expect(text).toContain("Truncated");
    expect(text.endsWith("the end")).toBe(true);
    expect(text).not.toContain("�");
  });

  it("marks a source with more turns than a handoff reads", () => {
    const turns = Array.from(
      { length: FORK_HANDOFF_TURN_LIMIT + 1 },
      (_, index) => turn(`n${String(index)}`, 1),
    );
    const text = forkHandoff("session_source", turns);

    expect(text).toContain("Truncated");
    expect(text).not.toContain("ask n0\n");
    expect(text).toContain(`ask n${String(FORK_HANDOFF_TURN_LIMIT)}`);
  });

  it("holds the source ID and turn texts and nothing from the Node", () => {
    const text = forkHandoff("session_source", [turn("one")]);

    expect(text.split("\n\n")).toEqual([
      "Context handoff from Session session_source. Its completed turns follow, oldest first. Continue from them.",
      "User:\nask one",
      "Assistant:\n" + turn("one").responseText,
    ]);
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
    "refuses a coding Session, a host-authority Session and one with no executor",
    () =>
      Effect.gen(function* () {
        const worktree = {
          baseRef: "main",
          baseRevision: "a".repeat(40),
          branch: "maia/workspace_a",
          setup: "none",
          state: "active",
        };
        const refused = yield* Effect.forEach(
          [source({ worktree }), source({ containment: "none" })],
          (session) => refusal(registry, session),
        );
        const coding = expect.objectContaining({
          code: "command_not_implemented",
          message: expect.stringContaining(
            "A coding Session cannot be forked yet",
          ),
        });
        expect(refused).toEqual([coding, coding]);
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
    "refuses to switch a coding Session as it refuses to fork one",
    () =>
      Effect.gen(function* () {
        const worktree = {
          baseRef: "main",
          baseRevision: "a".repeat(40),
          branch: "maia/workspace_a",
          setup: "none",
          state: "active",
        };

        const refused = yield* Effect.flip(
          forkBinding(registry, source({ worktree }), {
            connectionId: "connection_b",
          }),
        );

        expect(refused.message).toContain(
          "A coding Session cannot be forked yet",
        );
      }),
  );
});

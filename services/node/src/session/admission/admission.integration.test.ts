import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem, Layer, Ref } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { expect } from "vitest";

import {
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
  runInteractionTestCliWith,
} from "../../testing/built-interaction.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";
import { FAKE_EXECUTOR_HOLD_MARKER } from "../../testing/fake-executors.js";

import { HostCapacity } from "./index.js";

// P1-8 MEM: the memory guard as the Node composes it. The real wiring of
// `run-desktop-node.ts` (the Session check, the turn check and the event
// recorder) runs over a host whose memory reading the test sets.

const cli = (root: string, argv: readonly string[]) =>
  Effect.map(runInteractionTestCli(root, argv), interactionCliResult);

type TurnView = {
  readonly turn: { readonly sessionRevision: string; readonly state: string };
};
const showTurn = (root: string, turnId: string) =>
  Effect.map(
    cli(root, ["session", "turn", "show", turnId]),
    (shown) => shown as TurnView,
  );

/** Polls until the turn runs; returns the Session revision a new turn compares. */
const untilRunning = (root: string, turnId: string) => {
  const read: Effect.Effect<string, unknown, ChildProcessSpawner> = Effect.gen(
    function* () {
      const { turn } = yield* showTurn(root, turnId);
      if (turn.state === "running") return turn.sessionRevision;
      yield* Effect.sleep("50 millis");
      return yield* read;
    },
  );
  return read.pipe(Effect.timeout("20 seconds"));
};

const workspaceOf = (root: string) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      yield* cli(root, ["project", "list"]),
    ).items;
    const [workspace] = workspaceListResultSchema.parse(
      yield* cli(root, ["workspace", "list", "--project", project?.id ?? ""]),
    ).items;
    return workspace?.id ?? "";
  });

/** A Session with no first turn: the Session check is the one check that can refuse it. */
const createSession = (root: string, workspaceId: string, text?: string) =>
  runInteractionTestCli(root, [
    "session",
    "create",
    "--workspace",
    workspaceId,
    "--harness",
    "codex-cli",
    ...(text === undefined ? [] : ["--text", text]),
  ]);

const sessionCount = (root: string) =>
  Effect.map(
    cli(root, ["session", "list", "--all", "--limit", "50"]),
    (listed) => (listed as { readonly items: readonly unknown[] }).items.length,
  );

/** The error a refused call printed: a batch prints it on stdout with its items, a single call on stderr. */
const errorOf = (output: {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
}) => {
  expect(output.code).not.toBe(0);
  return (
    JSON.parse(output.stderr === "" ? output.stdout : output.stderr) as {
      readonly error: { readonly code: string; readonly message: string };
    }
  ).error;
};

/** The memory events the public reader returns, as the Node journaled them. */
const memoryEvents = (root: string) =>
  Effect.map(
    cli(root, ["events", "read", "--kind", "node.memory.changed"]),
    (page) =>
      (
        page as {
          readonly events: readonly {
            readonly kind: string;
            readonly payload: unknown;
          }[];
        }
      ).events.map(({ kind, payload }) => ({ kind, payload })),
  );

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "the composed Node refuses a new Session and a new turn under low memory naming the setting, leaves the running turn alone and journals one event",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-memory-",
      });
      const memory = yield* Ref.make(60);
      yield* startFakeExecutorNode(
        root,
        undefined,
        Layer.succeed(HostCapacity, {
          read: Effect.map(Ref.get(memory), (memoryAvailablePercent) => ({
            diskFreePercent: 50,
            loadPerCpu: 0.1,
            memoryAvailablePercent,
          })),
        }),
      );
      yield* setUpAsPerson(root);
      const workspaceId = yield* workspaceOf(root);

      // A turn runs while memory is healthy.
      const [held] = (
        interactionCliResult(
          yield* createSession(root, workspaceId, FAKE_EXECUTOR_HOLD_MARKER),
        ) as {
          readonly items: readonly {
            readonly sessionId: string;
            readonly turnId: string;
          }[];
        }
      ).items;
      if (held === undefined) return yield* Effect.die("No held turn.");
      const revision = yield* untilRunning(root, held.turnId);
      expect(yield* memoryEvents(root)).toEqual([]);

      yield* Ref.set(memory, 5);

      // The guard refuses a new Session and a new turn, naming the setting.
      const refusals = [
        yield* createSession(root, workspaceId),
        yield* runInteractionTestCliWith(root, {
          argv: [
            "session",
            "turn",
            "send",
            "--session",
            held.sessionId,
            "--expected-revision",
            revision,
            "--prompt-stdin",
          ],
          input: "more",
        }),
      ].map(errorOf);
      refusals.forEach((error) => {
        expect(error.code).toBe("saturated");
        expect(error.message).toContain(
          "measured 5 % available; required >= 10 % available (node.min_memory_available_percent)",
        );
      });

      // The refused create left no Session behind.
      expect(yield* sessionCount(root)).toBe(1);

      // The running turn keeps running and its Session keeps its revision.
      expect((yield* showTurn(root, held.turnId)).turn).toMatchObject({
        sessionRevision: revision,
        state: "running",
      });

      // Two refusals at one level journal one event.
      expect(yield* memoryEvents(root)).toEqual([
        {
          kind: "node.memory.changed",
          payload: {
            availablePercent: 5,
            level: "refuse",
            previousLevel: "ok",
            thresholdPercent: 10,
          },
        },
      ]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  120_000,
);

import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import type * as P from "@maiaos/protocol";
import {
  type Cause,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, describe, expect, it } from "vitest";

import {
  liveTerminalOutputPolicy,
  makeLiveTerminalOutput,
} from "../live/index.js";

import {
  makeTerminalScreenService,
  SCREEN_IDLE_EVICT_MS,
  SCREEN_IDLE_SWEEP_MS,
} from "./service.js";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

const nodePlatformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

const makeTerminal = (
  overrides: Partial<P.LiveTerminalSession> = {},
): P.LiveTerminalSession => ({
  capability: {
    containment: "process_group",
    platform: "linux",
    tier: "local_user_interactive",
  },
  cleanup: { state: "pending" },
  controller: JSON.parse("null") as P.LiveTerminalSession["controller"],
  createdAt: "2026-12-09T00:00:00.000Z",
  generation: 1,
  id: "terminal_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: "maia.terminal/v1alpha1",
  state: "running",
  updatedAt: "2026-12-09T00:00:00.000Z",
  viewport: { columns: 8, rows: 3 },
  workspaceId: "workspace_01",
  workspaceRevision: "1",
  ...overrides,
});

const temporaryDirectories: string[] = [];

afterEach(async () => {
  const pending = temporaryDirectories.splice(0);
  await Promise.all(
    pending.map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

type FakeRequest = {
  readonly cols?: number;
  readonly dataBase64?: string;
  readonly id: string;
  readonly op: string;
  readonly rows?: number;
};

type RecordedOp = {
  readonly cols?: number;
  readonly id: string;
  readonly op: string;
  readonly rows?: number;
};

/** Deterministic in-memory fake spawner for TestClock lifecycle & crash tests. */
const makeFakeSpawner = (
  options: { readonly failNextSnapshot?: boolean } = {},
) => {
  const spawns: string[] = [];
  const ops: RecordedOp[] = [];
  let failOnce = options.failNextSnapshot === true;
  let closedCount = 0;

  const spawner = ChildProcessSpawner.of({
    exitCode: () => Effect.succeed(0 as never),
    lines: () => Effect.succeed([]),
    spawn: (command) =>
      Effect.gen(function* () {
        spawns.push(String(command));
        const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
        const stdinStream =
          command._tag === "StandardCommand" &&
          command.options.stdin !== undefined &&
          typeof command.options.stdin === "object" &&
          !("_tag" in command.options.stdin)
            ? (command.options.stdin as Stream.Stream<Uint8Array>)
            : Stream.empty;
        const screens = new Map<
          string,
          { cols: number; rows: number; text: string }
        >();
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();
        yield* stdinStream.pipe(
          Stream.runForEach((chunk) =>
            Effect.gen(function* () {
              const line = decoder.decode(chunk).trim();
              if (line.length === 0) return;
              const request = JSON.parse(line) as FakeRequest;
              ops.push({
                ...(request.cols === undefined ? {} : { cols: request.cols }),
                id: request.id,
                op: request.op,
                ...(request.rows === undefined ? {} : { rows: request.rows }),
              });
              if (request.op === "snapshot" && failOnce) {
                failOnce = false;
                yield* Queue.end(stdout);
                return;
              }
              switch (request.op) {
                case "open":
                  screens.set(request.id, {
                    cols: request.cols ?? 8,
                    rows: request.rows ?? 3,
                    text: "",
                  });
                  yield* Queue.offer(stdout, encoder.encode('{"ok":true}\n'));
                  break;
                case "feed": {
                  const state = screens.get(request.id);
                  if (state !== undefined) {
                    state.text += Buffer.from(
                      request.dataBase64 ?? "",
                      "base64",
                    ).toString("utf8");
                  }
                  yield* Queue.offer(stdout, encoder.encode('{"ok":true}\n'));
                  break;
                }
                case "resize": {
                  const state = screens.get(request.id);
                  if (state !== undefined) {
                    state.cols = request.cols ?? state.cols;
                    state.rows = request.rows ?? state.rows;
                    state.text += `[R:${String(state.cols)}x${String(state.rows)}]`;
                  }
                  yield* Queue.offer(stdout, encoder.encode('{"ok":true}\n'));
                  break;
                }
                case "evict":
                  screens.delete(request.id);
                  yield* Queue.offer(stdout, encoder.encode('{"ok":true}\n'));
                  break;
                case "snapshot": {
                  const state = screens.get(request.id) ?? {
                    cols: 8,
                    rows: 3,
                    text: "",
                  };
                  const rows = Array.from({ length: state.rows }, (_, index) =>
                    index === 0 ? state.text : "",
                  );
                  yield* Queue.offer(
                    stdout,
                    encoder.encode(
                      `${JSON.stringify({
                        altScreen: false,
                        cols: state.cols,
                        cursor: { col: 0, row: 0, visible: true },
                        ok: true,
                        rows,
                        rowsCount: state.rows,
                        title: "",
                      })}\n`,
                    ),
                  );
                  break;
                }
                default:
                  break;
              }
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              closedCount += 1;
            }).pipe(Effect.andThen(Queue.end(stdout))),
          ),
          Effect.forkScoped,
        );
        return {
          all: Stream.empty,
          exitCode: Effect.succeed(0 as never),
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          pid: 12_345 as never,
          stderr: Stream.empty,
          stdin: undefined as never,
          stdout: Stream.fromQueue(stdout),
          unref: Effect.void,
        } as never;
      }),
    streamLines: () => Stream.empty,
    streamString: () => Stream.empty,
    string: () => Effect.succeed(""),
  });

  return {
    get closedCount() {
      return closedCount;
    },
    layer: Layer.succeed(ChildProcessSpawner, spawner),
    ops,
    spawns,
  };
};

describe("TerminalScreenService", () => {
  it("replays ordered resizes between writes before first snapshot and across incremental deltas using real maia-screen", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const output = yield* makeLiveTerminalOutput();
          const screen = yield* makeTerminalScreenService({
            developmentRoot: REPO_ROOT,
          });
          yield* output.open("terminal_01", 1, 0n);
          yield* output.recordInitialViewport("terminal_01", 1, {
            columns: 8,
            rows: 3,
          });
          yield* output.append({
            bytes: new TextEncoder().encode("1234567890"),
            generation: 1,
            terminalId: "terminal_01",
          });
          yield* output.recordResize("terminal_01", 1, {
            columns: 12,
            rows: 3,
          });
          yield* output.append({
            bytes: new TextEncoder().encode("\r\n\u001B]2;ready\u0007ok"),
            generation: 1,
            terminalId: "terminal_01",
          });
          const terminal = makeTerminal({ viewport: { columns: 12, rows: 3 } });
          const first = yield* screen.snapshot(terminal, output);
          const second = yield* screen.snapshot(terminal, output);
          return { first, second };
        }),
      ).pipe(Effect.provide(nodePlatformLayer)),
    );

    expect(result.first.cols).toBe(12);
    expect(result.first.rowsCount).toBe(3);
    expect(result.first.rows[0]).toBe("1234567890");
    expect(result.first.rows[1]).toBe("ok");
    expect(result.first.title).toBe("ready");
    expect(result.first.truncated).toBe(false);
    expect(result.second).toEqual(result.first);
  });

  it("spawns on demand, evicts idle VTs at 300s under TestClock, stops the sidecar, and reopens cleanly", async () => {
    const directory = await mkdtemp(join(tmpdir(), "maia-screen-fake-"));
    temporaryDirectories.push(directory);
    const fakeBin = join(directory, "maia-screen");
    await writeFile(fakeBin, "#!/bin/sh\n");
    await chmod(fakeBin, 0o755);

    const fake = makeFakeSpawner();
    const layer = Layer.mergeAll(
      NodeFileSystem.layer,
      NodePath.layer,
      fake.layer,
      TestClock.layer(),
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const output = yield* makeLiveTerminalOutput();
          const screen = yield* makeTerminalScreenService({
            resolveBinary: () => Effect.succeed(fakeBin),
          });
          // Zero spawns before first snapshot.
          expect(fake.spawns.length).toBe(0);

          yield* output.open("terminal_01", 1, 0n);
          yield* output.recordInitialViewport("terminal_01", 1, {
            columns: 8,
            rows: 3,
          });
          yield* output.append({
            bytes: new TextEncoder().encode("hi"),
            generation: 1,
            terminalId: "terminal_01",
          });
          const terminal = makeTerminal();

          const snap1 = yield* screen.snapshot(terminal, output);
          expect(snap1.rows[0]).toBe("hi");
          expect(fake.spawns.length).toBe(1);

          // Advance 240s: below 300s idle boundary, keep VT alive.
          yield* TestClock.adjust(Duration.millis(4 * SCREEN_IDLE_SWEEP_MS));
          expect(fake.ops.some((op) => op.op === "evict")).toBe(false);

          // Reaccess refreshes lastAccessMs at t=240s.
          yield* screen.snapshot(terminal, output);
          // Advance another 240s (240s since last access): still alive.
          yield* TestClock.adjust(Duration.millis(4 * SCREEN_IDLE_SWEEP_MS));
          expect(fake.ops.some((op) => op.op === "evict")).toBe(false);

          // Advance 60s (300s since last access): evict VT and stop sidecar.
          yield* TestClock.adjust(Duration.millis(SCREEN_IDLE_SWEEP_MS));
          expect(fake.ops.some((op) => op.op === "evict")).toBe(true);
          expect(fake.closedCount).toBe(1);

          // Next snapshot spawns a fresh sidecar and replays cleanly.
          const snap2 = yield* screen.snapshot(terminal, output);
          expect(snap2.rows[0]).toBe("hi");
          expect(fake.spawns.length).toBe(2);
          expect(SCREEN_IDLE_EVICT_MS).toBe(300_000);
        }),
      ).pipe(Effect.provide(layer)),
    );
  });

  it("recovers from sidecar crash by tearing down, replaying ordered resizes, and keeping truncation across deltas", async () => {
    const directory = await mkdtemp(join(tmpdir(), "maia-screen-crash-"));
    temporaryDirectories.push(directory);
    const fakeBin = join(directory, "maia-screen");
    await writeFile(fakeBin, "#!/bin/sh\n");
    await chmod(fakeBin, 0o755);

    const fake = makeFakeSpawner({ failNextSnapshot: true });
    const layer = Layer.mergeAll(
      NodeFileSystem.layer,
      NodePath.layer,
      fake.layer,
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const output = yield* makeLiveTerminalOutput({
            ...liveTerminalOutputPolicy,
            terminalChunks: 2,
          });
          const screen = yield* makeTerminalScreenService({
            resolveBinary: () => Effect.succeed(fakeBin),
          });
          yield* output.open("terminal_01", 2, 0n);
          yield* output.recordInitialViewport("terminal_01", 2, {
            columns: 8,
            rows: 3,
          });
          // Non-zero generation floor with zero evicted chunks keeps truncated false.
          yield* output.append({
            bytes: new TextEncoder().encode("A"),
            generation: 2,
            terminalId: "terminal_01",
          });
          yield* output.recordResize("terminal_01", 2, {
            columns: 10,
            rows: 3,
          });
          yield* output.append({
            bytes: new TextEncoder().encode("B"),
            generation: 2,
            terminalId: "terminal_01",
          });

          const terminal = makeTerminal({
            generation: 2,
            viewport: { columns: 10, rows: 3 },
          });
          const recovered = yield* screen.snapshot(terminal, output);
          expect(fake.spawns.length).toBe(2);
          expect(recovered.rows[0]).toBe("A[R:10x3]B");
          expect(recovered.truncated).toBe(false);

          // Append 2 more chunks so the ring evicts the oldest chunk.
          yield* output.append({
            bytes: new TextEncoder().encode("C"),
            generation: 2,
            terminalId: "terminal_01",
          });
          yield* output.append({
            bytes: new TextEncoder().encode("D"),
            generation: 2,
            terminalId: "terminal_01",
          });
          const afterEvict = yield* screen.snapshot(terminal, output);
          expect(afterEvict.truncated).toBe(true);

          // Incremental delta with no new eviction still keeps truncated true.
          yield* output.append({
            bytes: new TextEncoder().encode("E"),
            generation: 2,
            terminalId: "terminal_01",
          });
          const delta = yield* screen.snapshot(terminal, output);
          expect(delta.truncated).toBe(true);
          expect(Option.isSome(Option.some(delta.cursorSeq))).toBe(true);
        }),
      ).pipe(Effect.provide(layer)),
    );
  });
});

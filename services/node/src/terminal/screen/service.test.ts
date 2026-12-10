import { Buffer } from "node:buffer";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import type * as P from "@maiaos/protocol";
import {
  type Cause,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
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

import { makeTerminalScreenService, SCREEN_IDLE_EVICT_MS } from "./service.js";

const nodePlatformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

const makeTerminal = (
  overrides: {
    readonly generation?: number;
    readonly viewport?: P.LiveTerminalViewport;
  } = {},
): P.LiveTerminalSession => ({
  capability: {
    assumption:
      "cooperative_unsandboxed_local_user_code_may_include_automation",
    hardContainment: false,
    limits: {
      cpuTime: "unavailable",
      memory: "unavailable",
      processCount: "unavailable",
      survivorCleanup: "unavailable",
      wallTime: "cooperative",
    },
    measurementSources: {
      host: "process_host",
      knownMembers: "linux_cgroup",
    },
    releaseQualified: false,
    revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1",
    sourceCandidate: true,
    tier: "local_user_interactive_terminal",
  },
  chunkHead: "0",
  cleanup: { semantic: "known_identity_members", state: "pending" },
  createdAt: "2026-12-09T00:00:00.000Z",
  eventHead: "0",
  generation: overrides.generation ?? 1,
  id: "terminal_01",
  mutationHead: "0",
  projectId: "project_01",
  revision: "1",
  schemaVersion: "maia.terminal-session/v1alpha1",
  state: "running",
  updatedAt: "2026-12-09T00:00:00.000Z",
  viewport: overrides.viewport ?? { columns: 8, rows: 3 },
  workspaceId: "workspace_01",
  workspaceRevision: "1",
});

const temporaryDirectories: string[] = [];

const makeStubBinary = async () => {
  const directory = await mkdtemp(join(tmpdir(), "maia-screen-stub-"));
  await chmod(directory, 0o700);
  temporaryDirectories.push(directory);
  const bin = join(directory, "maia-screen");
  const script = [
    "#!/usr/bin/env node",
    "const rl = require('node:readline').createInterface({ input: process.stdin });",
    "const map = new Map();",
    "rl.on('line', (line) => {",
    "  if (!line.trim()) return;",
    "  const req = JSON.parse(line);",
    "  if (req.op === 'open') { map.set(req.id, { cols: req.cols, rows: req.rows, log: ['O:' + req.cols + 'x' + req.rows] }); process.stdout.write('{\"ok\":true}\\n'); }",
    "  else if (req.op === 'feed') { const s = map.get(req.id); if (s) s.log.push('F:' + Buffer.from(req.dataBase64, 'base64').toString('utf8')); process.stdout.write('{\"ok\":true}\\n'); }",
    "  else if (req.op === 'resize') { const s = map.get(req.id); if (s) { s.cols = req.cols; s.rows = req.rows; s.log.push('R:' + req.cols + 'x' + req.rows); } process.stdout.write('{\"ok\":true}\\n'); }",
    "  else if (req.op === 'evict') { map.delete(req.id); process.stdout.write('{\"ok\":true}\\n'); }",
    "  else if (req.op === 'snapshot') { const s = map.get(req.id); const rows = Array.from({ length: s.rows }, (_, i) => i === 0 ? s.log.join('|') : ''); process.stdout.write(JSON.stringify({ ok: true, altScreen: false, cols: s.cols, cursor: { col: 0, row: 0, visible: true }, rows, rowsCount: s.rows, title: 'stub' }) + '\\n'); }",
    "});",
  ].join("\n");
  await writeFile(bin, `${script}\n`);
  await chmod(bin, 0o755);
  return bin;
};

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

/** Deterministic in-memory fake spawner for TestClock, crash, and interrupt tests. */
const makeFakeSpawner = (
  options: {
    readonly failNextSnapshot?: boolean;
    readonly finishSpawn?: Deferred.Deferred<boolean>;
    readonly spawnStarted?: Deferred.Deferred<boolean>;
    readonly stallEvict?: Deferred.Deferred<boolean>;
  } = {},
) => {
  const spawns: string[] = [];
  const ops: RecordedOp[] = [];
  let failOnce = options.failNextSnapshot === true;
  let closedCount = 0;
  let spawnReturnedCount = 0;
  let blockFirstSpawn = options.spawnStarted !== undefined;

  const spawner = ChildProcessSpawner.of({
    exitCode: () => Effect.succeed(0 as never),
    lines: () => Effect.succeed([]),
    spawn: (command) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          spawns.push(String(command));
          const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              closedCount += 1;
            }).pipe(Effect.andThen(Queue.end(stdout))),
          );
          if (blockFirstSpawn && options.spawnStarted !== undefined) {
            blockFirstSpawn = false;
            yield* Deferred.succeed(options.spawnStarted, true);
            if (options.finishSpawn !== undefined) {
              yield* Deferred.await(options.finishSpawn);
            }
          }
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
                    if (options.stallEvict !== undefined) {
                      yield* Deferred.succeed(options.stallEvict, true);
                      yield* Effect.never;
                    }
                    screens.delete(request.id);
                    yield* Queue.offer(stdout, encoder.encode('{"ok":true}\n'));
                    break;
                  case "snapshot": {
                    const state = screens.get(request.id) ?? {
                      cols: 8,
                      rows: 3,
                      text: "",
                    };
                    const rows = Array.from(
                      { length: state.rows },
                      (_, index) => (index === 0 ? state.text : ""),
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
            Effect.forkScoped,
          );
          spawnReturnedCount += 1;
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
      ),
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
    get spawnReturnedCount() {
      return spawnReturnedCount;
    },
    spawns,
  };
};

describe("TerminalScreenService", () => {
  it("replays ordered resizes over a real stdio child and never reverts to a stale pre-lock viewport", async () => {
    const stubBin = await makeStubBinary();
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const output = yield* makeLiveTerminalOutput();
          const screen = yield* makeTerminalScreenService({
            resolveBinary: () => Effect.succeed(stubBin),
          });
          yield* output.open("terminal_01", 1, 0n);
          yield* output.recordInitialViewport("terminal_01", 1, {
            columns: 8,
            rows: 3,
          });
          yield* output.append({
            bytes: new TextEncoder().encode("first"),
            generation: 1,
            terminalId: "terminal_01",
          });
          // Clean read before any resize or eviction reports truncated=false.
          const clean = yield* screen.snapshot(
            makeTerminal({ viewport: { columns: 8, rows: 3 } }),
            output,
          );
          yield* output.recordResize("terminal_01", 1, {
            columns: 12,
            rows: 4,
          });
          yield* output.append({
            bytes: new TextEncoder().encode("second"),
            generation: 1,
            terminalId: "terminal_01",
          });
          // Pass a STALE pre-lock DB viewport (8x3): replay must keep captured headViewport (12x4).
          const staleTerminal = makeTerminal({
            viewport: { columns: 8, rows: 3 },
          });
          const first = yield* screen.snapshot(staleTerminal, output);
          const second = yield* screen.snapshot(staleTerminal, output);
          return { clean, first, second };
        }),
      ).pipe(Effect.provide(nodePlatformLayer)),
    );

    expect(result.clean.truncated).toBe(false);
    expect(result.first.cols).toBe(12);
    expect(result.first.rowsCount).toBe(4);
    expect(result.first.rows[0]).toBe("O:8x3|F:first|R:12x4|F:second");
    expect(result.first.title).toBe("stub");
    // Resize-boundary replay reports truncated=true.
    expect(result.first.truncated).toBe(true);
    expect(result.second).toEqual(result.first);
  });

  it("evicts idle VTs at the exact 300s deadline after reaccess under TestClock", async () => {
    const stubBin = await makeStubBinary();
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
            resolveBinary: () => Effect.succeed(stubBin),
          });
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

          // Reaccess at t=240s; deadline shifts to t=540s (exact 300s from reaccess).
          yield* TestClock.adjust(Duration.millis(240_000));
          expect(fake.ops.some((op) => op.op === "evict")).toBe(false);
          yield* screen.snapshot(terminal, output);

          // At t=539.999s (299.999s since reaccess): still alive.
          yield* TestClock.adjust(Duration.millis(299_999));
          expect(fake.ops.some((op) => op.op === "evict")).toBe(false);

          // At t=540s (exact 300s since reaccess): evicted and sidecar stopped.
          yield* TestClock.adjust(Duration.millis(1));
          expect(fake.ops.some((op) => op.op === "evict")).toBe(true);
          expect(fake.closedCount).toBe(1);

          const snap2 = yield* screen.snapshot(terminal, output);
          expect(snap2.rows[0]).toBe("hi");
          expect(fake.spawns.length).toBe(2);
          expect(SCREEN_IDLE_EVICT_MS).toBe(300_000);
        }),
      ).pipe(Effect.provide(layer)),
    );
  });

  it("advances replay boundary and sets truncated=true when resize history overflows after output", async () => {
    const stubBin = await makeStubBinary();
    const fake = makeFakeSpawner();
    const layer = Layer.mergeAll(
      NodeFileSystem.layer,
      NodePath.layer,
      fake.layer,
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const output = yield* makeLiveTerminalOutput();
          const screen = yield* makeTerminalScreenService({
            resolveBinary: () => Effect.succeed(stubBin),
          });
          yield* output.open("terminal_01", 1, 0n);
          yield* output.recordInitialViewport("terminal_01", 1, {
            columns: 8,
            rows: 3,
          });
          yield* output.append({
            bytes: new TextEncoder().encode("before"),
            generation: 1,
            terminalId: "terminal_01",
          });
          // Overflow the 1,024-entry resize ring after appending output bytes.
          yield* Effect.forEach(
            Array.from({ length: 1025 }, (_, index) => index),
            (index) =>
              output.recordResize("terminal_01", 1, {
                columns: 10 + (index % 20),
                rows: 4,
              }),
            { discard: true },
          );
          yield* output.append({
            bytes: new TextEncoder().encode("after"),
            generation: 1,
            terminalId: "terminal_01",
          });
          const terminal = makeTerminal({ viewport: { columns: 14, rows: 4 } });
          const snapshot = yield* screen.snapshot(terminal, output);
          const readResult = yield* output.read(terminal, {
            afterChunkCursor: "0",
            limit: 8,
            terminalId: terminal.id,
          });
          // Screen skips pre-resize bytes and sets truncated=true without evicting terminal.read bytes.
          expect(snapshot.truncated).toBe(true);
          expect(snapshot.rows[0]).not.toContain("before");
          expect(snapshot.rows[0]).toContain("after");
          expect(readResult.gap).toBeUndefined();
          const readText = readResult.items
            .map((item) =>
              Buffer.from(item.bytesBase64, "base64").toString("utf8"),
            )
            .join("");
          expect(readText).toBe("beforeafter");
        }),
      ).pipe(Effect.provide(layer)),
    );
  });

  it("closes a newly spawned sidecar when startup is interrupted right after spawn resolves", async () => {
    const stubBin = await makeStubBinary();
    const spawnStarted = Effect.runSync(Deferred.make<boolean>());
    const finishSpawn = Effect.runSync(Deferred.make<boolean>());
    const fake = makeFakeSpawner({ finishSpawn, spawnStarted });
    const layer = Layer.mergeAll(
      NodeFileSystem.layer,
      NodePath.layer,
      fake.layer,
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const output = yield* makeLiveTerminalOutput();
          const screen = yield* makeTerminalScreenService({
            resolveBinary: () => Effect.succeed(stubBin),
          });
          yield* output.open("terminal_01", 1, 0n);
          yield* output.recordInitialViewport("terminal_01", 1, {
            columns: 8,
            rows: 3,
          });
          yield* output.append({
            bytes: new TextEncoder().encode("ready"),
            generation: 1,
            terminalId: "terminal_01",
          });
          const terminal = makeTerminal();

          // Start snapshot, wait until spawn acquires the child, queue an interrupt,
          // then let spawn complete so the pending interrupt fires before registration.
          const fiber = yield* Effect.forkChild(
            screen.snapshot(terminal, output),
          );
          yield* Deferred.await(spawnStarted);
          const interruptFiber = yield* Effect.forkChild(
            Fiber.interrupt(fiber),
          );
          yield* Deferred.succeed(finishSpawn, true);
          yield* Fiber.await(interruptFiber);
          yield* Fiber.await(fiber);

          expect(fake.spawns.length).toBe(1);
          expect(fake.spawnReturnedCount).toBe(1);
          expect(fake.closedCount).toBe(1);

          // Next snapshot cleanly spawns a fresh sidecar.
          const recovered = yield* screen.snapshot(terminal, output);
          expect(fake.spawns.length).toBe(2);
          expect(fake.spawnReturnedCount).toBe(2);
          expect(recovered.rows[0]).toBe("ready");
          expect(recovered.truncated).toBe(false);
        }),
      ).pipe(Effect.provide(layer)),
    );
  });

  it("closes the active sidecar on interrupted eviction and recovers cleanly on crash", async () => {
    const stubBin = await makeStubBinary();
    const stallEvict = Effect.runSync(Deferred.make<boolean>());
    const fake = makeFakeSpawner({ failNextSnapshot: true, stallEvict });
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
            resolveBinary: () => Effect.succeed(stubBin),
          });
          yield* output.open("terminal_01", 2, 0n);
          yield* output.recordInitialViewport("terminal_01", 2, {
            columns: 8,
            rows: 3,
          });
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
          // Simulated EOF crash on first snapshot retries once and reproduces exact order.
          const recovered = yield* screen.snapshot(terminal, output);
          expect(fake.spawns.length).toBe(2);
          expect(recovered.rows[0]).toBe("A[R:10x3]B");
          expect(recovered.truncated).toBe(true);

          // Interrupt an in-flight evict: must tear down the active sidecar cleanly.
          const evictFiber = yield* Effect.forkChild(
            screen.evict("terminal_01"),
          );
          yield* Deferred.await(stallEvict);
          yield* Fiber.interrupt(evictFiber);

          // Next snapshot spawns a fresh sidecar (3rd) cleanly without desynced replies.
          const afterInterrupt = yield* screen.snapshot(terminal, output);
          expect(fake.spawns.length).toBe(3);
          expect(afterInterrupt.rows[0]).toBe("A[R:10x3]B");

          // Overflow output ring and verify truncation stays true across incremental deltas.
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
          expect((yield* screen.snapshot(terminal, output)).truncated).toBe(
            true,
          );
          yield* output.append({
            bytes: new TextEncoder().encode("E"),
            generation: 2,
            terminalId: "terminal_01",
          });
          expect((yield* screen.snapshot(terminal, output)).truncated).toBe(
            true,
          );
        }),
      ).pipe(Effect.provide(layer)),
    );
  });
});

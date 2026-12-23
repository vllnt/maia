import { Buffer } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  FiberSet,
  FileSystem,
  Layer,
  Logger,
  Queue,
  Ref,
  Schedule,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { afterEach, describe, expect } from "vitest";

import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import type {
  ManagedInteractiveTerminalProcess,
  ManagedProcessExit,
  ProcessResourceManagerService,
} from "../../../runtime/process/resource/contract/index.js";
import {
  ProcessResourceManager,
  unavailableProcessResourceManagerHealth,
} from "../../../runtime/process/resource/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import { configureDatabase } from "../../../storage/schema/index.js";
import { seedSessionTestWorkspace } from "../../../testing/database.js";
import {
  keptTerminalAdoption,
  keptTerminalRecord,
} from "../../../testing/kept-terminal.js";
import {
  prepareLiveTerminalOperation,
  seedRunningLiveTerminal,
} from "../../../testing/live-terminal.js";
import {
  databaseFilesHoldOutput,
  tablesHoldingOutput,
} from "../../../testing/stored-output.js";
import {
  cleanTerminalExit,
  lostHelperTerminalProcess,
  printingTerminalProcess,
  runningTerminalProcess,
  terminalControlUnavailable,
  terminalOutputMarker,
} from "../../../testing/terminal-process.js";
import {
  keptTerminalDirectory,
  type KeptTerminalRecords,
  makeKeptTerminalRecords,
} from "../../kept/index.js";
import {
  liveTerminalOutputPolicy,
  makeLiveTerminalOutput,
} from "../output/index.js";
import type { LiveTerminalRuntimeState } from "../runtime-state/index.js";

import {
  releaseLiveTerminals,
  superviseLiveTerminalProcess,
} from "./supervision.js";

const roots: string[] = [];
const terminalId = "terminal_output_never_stored";

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const profilePaths = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

const unusedManager: ProcessResourceManagerService = {
  activeCount: Effect.succeed(0),
  health: Effect.succeed(unavailableProcessResourceManagerHealth),
  refresh: Effect.void,
  spawn: terminalControlUnavailable,
};

const inspectorLayer = RepositoryInspector.layer.pipe(
  Layer.provide(Layer.succeed(ProcessResourceManager, unusedManager)),
);

const seedTerminal = (
  paths: ResolvedProfilePaths,
  prepared?: Parameters<typeof prepareLiveTerminalOperation>[2],
): void => {
  const database = new DatabaseSync(paths.databasePath);
  configureDatabase(database);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  seedRunningLiveTerminal(database, terminalId);
  if (prepared !== undefined) {
    prepareLiveTerminalOperation(database, terminalId, prepared);
  }
  database.close();
};

const makeState = Effect.fn("LiveTerminalOutputTest.makeState")(function* (
  database: NodeDatabaseResource,
  records?: KeptTerminalRecords,
) {
  const state: LiveTerminalRuntimeState = {
    active: new Map(),
    database,
    fatal: yield* Deferred.make<never, NodeRuntimeError>(),
    fibers: yield* FiberSet.make<unknown, never>(),
    inspector: yield* RepositoryInspector,
    launchAdmission: yield* Semaphore.make(1),
    manager: unusedManager,
    output: yield* makeLiveTerminalOutput(),
    ...(records === undefined ? {} : { records }),
    scope: yield* Effect.scope,
  };
  return state;
});

const temporaryPaths = Effect.promise(() =>
  mkdtemp(join(tmpdir(), "maia-terminal-output-")),
).pipe(
  Effect.map((root) => {
    roots.push(root);
    return profilePaths(root);
  }),
);

/** Opens the Node database the way a starting Node does, restart recovery included. */
const acquireDatabase = (paths: ResolvedProfilePaths) =>
  Effect.acquireRelease(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
    (resource) => resource.release.pipe(Effect.orDie),
  );

/** Prints, exits and settles one terminal on a real database file; returns what a reader sees. */
const printAndSettle = Effect.fn("LiveTerminalOutputTest.printAndSettle")(
  function* (
    paths: ResolvedProfilePaths,
    process_: ManagedInteractiveTerminalProcess = printingTerminalProcess(),
  ) {
    const database = yield* acquireDatabase(paths);
    seedTerminal(paths);
    const state = yield* makeState(database);
    yield* superviseLiveTerminalProcess(state, terminalId, process_);
    yield* FiberSet.awaitEmpty(state.fibers);
    const { terminal } = yield* database.showTerminal(terminalId);
    const read = yield* state.output.read(terminal, {
      afterChunkCursor: "0",
      limit: 8,
      terminalId,
    });
    return { read, terminal };
  },
);

/** One Node process: the terminal prints, then the process stops while the terminal runs. */
const printUntilNodeStops = Effect.fn(
  "LiveTerminalOutputTest.printUntilNodeStops",
)(function* (
  paths: ResolvedProfilePaths,
  prepared?: Parameters<typeof prepareLiveTerminalOperation>[2],
) {
  const database = yield* acquireDatabase(paths);
  seedTerminal(paths, prepared);
  const state = yield* makeState(database);
  const printed = yield* Deferred.make<true>();
  yield* superviseLiveTerminalProcess(
    state,
    terminalId,
    runningTerminalProcess(printed),
  );
  yield* Deferred.await(printed);
  const { terminal } = yield* database.showTerminal(terminalId);
  return yield* state.output.read(terminal, {
    afterChunkCursor: "0",
    limit: 8,
    terminalId,
  });
});

/** The next Node process: it reopens the store and reads after `afterChunkCursor`. */
const readAfterRestart = Effect.fn("LiveTerminalOutputTest.readAfterRestart")(
  function* (paths: ResolvedProfilePaths, afterChunkCursor: string) {
    const database = yield* acquireDatabase(paths);
    const state = yield* makeState(database);
    const { terminal } = yield* database.showTerminal(terminalId);
    const read = yield* state.output.read(terminal, {
      afterChunkCursor,
      limit: 8,
      terminalId,
    });
    return { read, terminal };
  },
);

/**
 * One Node stops while its Terminal runs under a lease. A recorded Terminal has
 * its record file by name: shutdown reads the folder listing, never the record.
 */
const shutDownWithTerminal = Effect.fn("LiveTerminalOutputTest.shutDown")(
  function* (paths: ResolvedProfilePaths, recorded: boolean) {
    const database = yield* acquireDatabase(paths);
    seedTerminal(paths);
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = keptTerminalDirectory(paths.stateDirectory);
    const records = yield* makeKeptTerminalRecords(directory);
    if (recorded) {
      yield* fileSystem.makeDirectory(directory, { mode: 0o700 });
      yield* fileSystem.writeFileString(
        join(directory, `${terminalId}.json`),
        "{}",
        { mode: 0o600 },
      );
    }
    const events = yield* Ref.make<readonly string[]>([]);
    const note = (event: string) =>
      Ref.update(events, (all) => [...all, event]);
    const exited = yield* Deferred.make<ManagedProcessExit>();
    const terminals = yield* Scope.make("sequential");
    yield* Scope.addFinalizer(
      terminals,
      note("closed").pipe(
        Effect.andThen(Deferred.succeed(exited, cleanTerminalExit)),
      ),
    );
    const printed = yield* Deferred.make<true>();
    const state = {
      ...(yield* makeState(database, records)),
      scope: terminals,
    };
    yield* superviseLiveTerminalProcess(state, terminalId, {
      ...runningTerminalProcess(printed),
      exit: Deferred.await(exited),
      lease: { adoption: keptTerminalAdoption, keep: note("kept") },
    });
    yield* Deferred.await(printed);
    yield* releaseLiveTerminals(state, terminals);
    yield* FiberSet.awaitEmpty(state.fibers);
    const { terminal } = yield* database.showTerminal(terminalId);
    return {
      events: yield* Ref.get(events),
      ids: yield* records.ids,
      state: terminal.state,
    };
  },
);

const otherTerminalId = "terminal_output_other";

/** Seeds a second running Terminal beside the one `seedTerminal` seeded. */
const seedOtherTerminal = (paths: ResolvedProfilePaths): void => {
  const database = new DatabaseSync(paths.databasePath);
  configureDatabase(database);
  seedRunningLiveTerminal(database, otherTerminalId);
  database.close();
};

/** What the database holds for a Terminal: its state and what it knows of its cleanup. */
const storedTerminal = (paths: ResolvedProfilePaths, id: string) => {
  const stored = new DatabaseSync(paths.databasePath, { readOnly: true });
  const row = stored
    .prepare(
      `SELECT state, cleanup_state AS cleanupState
       FROM terminal_live_sessions WHERE terminal_id = ?`,
    )
    .get(id);
  stored.close();
  return {
    cleanupState: String(row?.cleanupState),
    state: String(row?.state),
  };
};

/** Polls until `ready` holds, for about three seconds. */
const waitUntil = <TValue, TError>(
  read: Effect.Effect<TValue, TError>,
  ready: (value: TValue) => boolean,
) =>
  read.pipe(
    Effect.flatMap((value) =>
      ready(value) ? Effect.succeed(value) : Effect.fail("not_ready" as const),
    ),
    Effect.retry({ schedule: Schedule.spaced("10 millis"), times: 300 }),
  );

/** Collects each `maia.node.*` log call of the effect under test, as its level and fields. */
const collectLog = (sink: string[]) =>
  Logger.layer([
    Logger.make(({ logLevel, message }) => {
      const text = JSON.stringify(
        message,
        (_key: string, value: unknown): unknown =>
          value instanceof Map ? Object.fromEntries(value) : value,
      );
      if (text.includes("maia.node.")) sink.push(`${logLevel} ${text}`);
    }),
  ]);

/**
 * Two Terminals share one runtime and each has a kept record. The first one
 * loses its helper while the second one goes on printing.
 */
const loseOneHelper = Effect.fn("LiveTerminalOutputTest.loseOneHelper")(
  function* (paths: ResolvedProfilePaths) {
    const database = yield* acquireDatabase(paths);
    seedTerminal(paths);
    seedOtherTerminal(paths);
    const records = yield* makeKeptTerminalRecords(
      keptTerminalDirectory(paths.stateDirectory),
    );
    yield* records.write(terminalId, keptTerminalRecord(terminalId));
    yield* records.write(otherTerminalId, keptTerminalRecord(otherTerminalId));
    const state = yield* makeState(database, records);
    const lose = yield* Deferred.make<true>();
    const chunks = yield* Queue.unbounded<Uint8Array>();
    yield* superviseLiveTerminalProcess(
      state,
      terminalId,
      lostHelperTerminalProcess(lose),
    );
    yield* superviseLiveTerminalProcess(state, otherTerminalId, {
      ...printingTerminalProcess(),
      exit: Effect.never,
      standardOutput: Stream.fromQueue(chunks),
    });
    yield* Queue.offer(chunks, terminalOutputMarker);
    yield* Deferred.succeed(lose, true);
    /**
     * The settlement stores `disconnected` first, then removes the kept record
     * and the active entry: wait for its last step, which the result reads.
     */
    yield* waitUntil(
      Effect.sync(() => state.active.has(terminalId)),
      (active) => !active,
    );
    yield* Queue.offer(chunks, terminalOutputMarker);
    const { terminal } = yield* database.showTerminal(otherTerminalId);
    const read = yield* waitUntil(
      state.output.read(terminal, {
        afterChunkCursor: "0",
        limit: 8,
        terminalId: otherTerminalId,
      }),
      (page) => page.items.length === 2,
    );
    const { terminal: lost } = yield* database.showTerminal(terminalId);
    return {
      active: [...state.active.keys()],
      fatal: yield* Deferred.isDone(state.fatal),
      lost: storedTerminal(paths, terminalId),
      lostCleanup: "cleanup" in lost ? lost.cleanup : undefined,
      other: {
        chunks: read.items.length,
        ...storedTerminal(paths, otherTerminalId),
      },
      recorded: yield* records.ids,
    };
  },
);

/** What the runtime's fatal fails with when the supervised Terminal meets `state`'s database and buffer. */
const fatalOf = (state: LiveTerminalRuntimeState) =>
  Effect.flip(Deferred.await(state.fatal)).pipe(Effect.timeout("5 seconds"));

/** One Terminal whose settlement the database refuses. */
const superviseWhileSettlementRefused = Effect.fn(
  "LiveTerminalOutputTest.settlementRefused",
)(function* (
  paths: ResolvedProfilePaths,
  process_: (
    lose: Deferred.Deferred<true>,
  ) => ManagedInteractiveTerminalProcess,
) {
  const database = yield* acquireDatabase(paths);
  seedTerminal(paths);
  const state = {
    ...(yield* makeState(database)),
    database: {
      ...database,
      recordLiveTerminalProcessSettlement: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "storage_failed",
            "The test database refused the settlement.",
          ),
        ),
    },
  };
  const lose = yield* Deferred.make<true>();
  yield* superviseLiveTerminalProcess(state, terminalId, process_(lose));
  yield* Deferred.succeed(lose, true);
  return yield* fatalOf(state);
});

/** One Terminal whose helper streams fine while the Node's own output buffer fails with `code`. */
const superviseWhileBufferFails = Effect.fn(
  "LiveTerminalOutputTest.bufferFails",
)(function* (
  paths: ResolvedProfilePaths,
  code: "frame_invalid" | "internal_error",
) {
  const database = yield* acquireDatabase(paths);
  seedTerminal(paths);
  const base = yield* makeState(database);
  const state = {
    ...base,
    output: {
      ...base.output,
      append: () =>
        Effect.fail(
          makeNodeRuntimeError(code, "The test output buffer failed."),
        ),
    },
  };
  yield* superviseLiveTerminalProcess(
    state,
    terminalId,
    printingTerminalProcess(),
  );
  const failure = yield* fatalOf(state);
  return { code: failure.code, stored: storedTerminal(paths, terminalId) };
});

describe("live Terminal supervision", () => {
  (
    [
      [
        "keeps a recorded Terminal's tree and settles nothing",
        true,
        ["kept", "closed"],
        "running",
        [terminalId],
      ],
      [
        "closes an unrecorded Terminal's process and settles its exit",
        false,
        ["closed"],
        "exited",
        [],
      ],
    ] as const
  ).forEach(([title, recorded, events, state, ids]) => {
    it.live(
      `at shutdown ${title}`,
      () =>
        Effect.gen(function* () {
          const paths = yield* temporaryPaths;
          const shutDown = yield* Effect.scoped(
            shutDownWithTerminal(paths, recorded),
          ).pipe(
            Effect.provide(Layer.merge(inspectorLayer, NodeFileSystem.layer)),
          );
          expect(shutDown).toEqual({ events, ids, state });
        }),
      30_000,
    );
  });

  it.live(
    "answers a cursor from before a Node restart with the cursor_expired gap",
    () =>
      Effect.gen(function* () {
        const paths = yield* temporaryPaths;
        const before = yield* Effect.scoped(printUntilNodeStops(paths)).pipe(
          Effect.provide(inspectorLayer),
        );
        const after = yield* Effect.scoped(
          readAfterRestart(paths, before.headChunkCursor),
        ).pipe(Effect.provide(inspectorLayer));

        expect(before).toMatchObject({ headChunkCursor: "1", items: [{}] });
        expect(after.terminal.state).toBe("disconnected");
        const head = liveTerminalOutputPolicy.generationCursors.toString();
        expect(after.read).toEqual({
          gap: {
            oldestAvailableCursor: head,
            reason: "cursor_expired",
            recovery: "resync-required",
          },
          headChunkCursor: head,
          items: [],
          method: "terminal.read",
          terminalId,
        });
        expect(
          databaseFilesHoldOutput(paths.databasePath, terminalOutputMarker),
        ).toBe(false);
      }),
    30_000,
  );

  (
    [
      ["terminal.session.resize", "running"],
      ["terminal.session.close", "closing"],
    ] as const
  ).forEach(([prepared, state]) => {
    it.live(
      `answers a pre-restart cursor with the gap when ${prepared} was prepared at the crash`,
      () =>
        Effect.gen(function* () {
          const paths = yield* temporaryPaths;
          const before = yield* Effect.scoped(
            printUntilNodeStops(paths, prepared),
          ).pipe(Effect.provide(inspectorLayer));
          const after = yield* Effect.scoped(
            readAfterRestart(paths, before.headChunkCursor),
          ).pipe(Effect.provide(inspectorLayer));

          expect(before.headChunkCursor).toBe("1");
          expect(after.terminal.state).toBe(state);
          expect(after.read.gap).toMatchObject({ reason: "cursor_expired" });
          expect(after.read.items).toEqual([]);
          expect(BigInt(after.read.headChunkCursor)).toBeGreaterThan(1n);
        }),
      30_000,
    );
  });

  it.live(
    "keeps output readable in memory and stores none of its bytes in SQLite",
    () =>
      Effect.gen(function* () {
        const paths = yield* temporaryPaths;
        const { read, terminal } = yield* Effect.scoped(
          printAndSettle(paths),
        ).pipe(Effect.provide(inspectorLayer));

        expect(terminal).toMatchObject({ chunkHead: "0", state: "exited" });
        expect(read.headChunkCursor).toBe("1");
        expect(
          read.items.map((chunk) =>
            "bytesBase64" in chunk
              ? Buffer.from(chunk.bytesBase64, "base64").toString("utf8")
              : "",
          ),
        ).toEqual([terminalOutputMarker.toString("utf8")]);

        const stored = new DatabaseSync(paths.databasePath, {
          readOnly: true,
        });
        const events = stored
          .prepare(
            `SELECT event_type AS eventType FROM terminal_live_events
             WHERE terminal_id = ? ORDER BY event_cursor`,
          )
          .all(terminalId)
          .map((row) => row.eventType);
        const holding = tablesHoldingOutput(stored, terminalOutputMarker);
        stored.close();
        expect(events).not.toContain("output");
        expect(events).toContain("exit");
        expect(holding).toEqual([]);
        expect(
          databaseFilesHoldOutput(paths.databasePath, terminalOutputMarker),
        ).toBe(false);
      }),
    30_000,
  );

  it.live(
    "ends a Terminal alone when its helper is lost: disconnected, cleanup unknown, record removed, one warning, no fatal, the other Terminal reads on",
    () =>
      Effect.gen(function* () {
        const paths = yield* temporaryPaths;
        const log: string[] = [];
        const result = yield* Effect.scoped(loseOneHelper(paths)).pipe(
          Effect.provide(Layer.merge(inspectorLayer, NodeFileSystem.layer)),
          Effect.provide(collectLog(log)),
        );

        expect(result).toEqual({
          active: [otherTerminalId],
          fatal: false,
          lost: { cleanupState: "unknown", state: "disconnected" },
          lostCleanup: expect.objectContaining({
            failure: {
              message: "The Maia native process-host protocol failed closed.",
              step: "run",
            },
            reason: "host_failed",
          }),
          other: { chunks: 2, cleanupState: "pending", state: "running" },
          recorded: [otherTerminalId],
        });
        expect(log).toHaveLength(1);
        expect(log[0]).toMatch(/^warn/i);
        expect(log[0]).toContain("maia.node.terminal_helper_lost");
        expect(log[0]).toContain(`"terminalId":"${terminalId}"`);
      }),
    30_000,
  );

  it.live(
    "keeps the host's reason when a Terminal's shell fails at launch",
    () =>
      Effect.gen(function* () {
        const paths = yield* temporaryPaths;
        const { terminal } = yield* Effect.scoped(
          printAndSettle(paths, {
            ...printingTerminalProcess(),
            cleanup: Effect.succeed({
              reason: "cleanup_unknown",
              state: "unknown",
            }),
            exit: Effect.succeed({
              hostFailure: {
                code: "internal",
                diagnostic: "target_exec_failed",
                phase: "launch",
              },
              reason: "host_failed",
              state: "failed",
            }),
          }),
        ).pipe(Effect.provide(inspectorLayer));

        expect(terminal).toMatchObject({
          cleanup: {
            failure: {
              message: "internal: target_exec_failed",
              step: "launch",
            },
            reason: "host_failed",
            state: "unknown",
          },
          state: "disconnected",
        });
      }),
    30_000,
  );

  (
    [
      ["a Terminal whose helper is lost", lostHelperTerminalProcess],
      ["a Terminal that exited", () => printingTerminalProcess()],
    ] as const
  ).forEach(([title, process_]) => {
    it.live(
      `stays fatal when the database cannot record the settlement of ${title}`,
      () =>
        Effect.gen(function* () {
          const paths = yield* temporaryPaths;
          const failure = yield* Effect.scoped(
            superviseWhileSettlementRefused(paths, process_),
          ).pipe(Effect.provide(inspectorLayer));

          expect(failure.code).toBe("storage_failed");
        }),
      30_000,
    );
  });

  /**
   * The Node's own output buffer failing with the code a lost helper's stream
   * also carries: the origin of the failure decides, not its code.
   */
  (["internal_error", "frame_invalid"] as const).forEach((code) => {
    it.live(
      `stays fatal when the Node's own output buffer fails with ${code}`,
      () =>
        Effect.gen(function* () {
          const paths = yield* temporaryPaths;
          const log: string[] = [];
          const result = yield* Effect.scoped(
            superviseWhileBufferFails(paths, code),
          ).pipe(
            Effect.provide(inspectorLayer),
            Effect.provide(collectLog(log)),
          );

          expect(result).toEqual({
            code,
            stored: { cleanupState: "pending", state: "running" },
          });
          expect(
            log.filter((line) => line.includes("terminal_helper_lost")),
          ).toEqual([]);
        }),
      30_000,
    );
  });
});

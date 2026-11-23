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
  Ref,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { afterEach, describe, expect } from "vitest";

import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import type {
  ManagedInteractiveTerminalProcess,
  ManagedProcessExit,
  ManagedProcessResourceSnapshot,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/contract/index.js";
import {
  ProcessResourceManager,
  unavailableProcessResourceManagerHealth,
} from "../../runtime/process/resource/index.js";
import { nativeHostCapability } from "../../runtime/process/resource/native-host/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import { configureDatabase } from "../../storage/schema/index.js";
import { seedSessionTestWorkspace } from "../../testing/database.js";
import { keptTerminalAdoption } from "../../testing/kept-terminal.js";
import {
  prepareLiveTerminalOperation,
  seedRunningLiveTerminal,
} from "../../testing/live-terminal.js";
import {
  databaseFilesHoldOutput,
  tablesHoldingOutput,
} from "../../testing/stored-output.js";
import {
  keptTerminalDirectory,
  type KeptTerminalRecords,
  makeKeptTerminalRecords,
} from "../kept/index.js";

import { liveTerminalOutputPolicy, makeLiveTerminalOutput } from "./output.js";
import type { LiveTerminalRuntimeState } from "./runtime-state.js";
import {
  releaseLiveTerminals,
  superviseLiveTerminalProcess,
} from "./supervision.js";

const roots: string[] = [];
const terminalId = "terminal_output_never_stored";
const marker = Buffer.from("MAIA-TM2A-OUTPUT-MARKER-7f3c9a1e\n", "utf8");
const nullValue: null = JSON.parse("null");
const cleanExit: ManagedProcessExit = {
  code: 0,
  signal: nullValue,
  state: "exited",
};
const capability = nativeHostCapability(
  0n,
  "local_user_interactive_terminal",
  "darwin-arm64",
);
const unavailableResource = {
  reason: "not_exposed",
  semantic: "test fixture metric",
  state: "unavailable",
} as const;
const resources: ManagedProcessResourceSnapshot = {
  cpuTimeMilliseconds: unavailableResource,
  fileDescriptorCount: unavailableResource,
  ioReadBytes: unavailableResource,
  ioWriteBytes: unavailableResource,
  memoryBytes: unavailableResource,
  observedPeakRssBytes: unavailableResource,
  processCount: unavailableResource,
  rssBytes: unavailableResource,
  wallTimeMilliseconds: unavailableResource,
};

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

const notImplemented = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      "The test terminal control is unavailable.",
    ),
  );

/** A PTY that prints `marker` once and exits cleanly with every member gone. */
const printingProcess = (): ManagedInteractiveTerminalProcess => {
  const snapshot = {
    capability,
    cleanup: { reason: "manual", state: "terminated" },
    exit: cleanExit,
    host: resources,
    observedAt: "2026-08-12T02:00:00.000Z",
    target: resources,
    treeId: "tree_output_test",
  } as const;
  return {
    capability,
    cleanup: Effect.succeed({
      proof: "cooperative_known_descendants_absent",
      state: "clean",
    }),
    control: "interactive-terminal",
    exit: Effect.succeed(cleanExit),
    latestSnapshot: Effect.succeed(snapshot),
    recentSnapshots: Effect.succeed([snapshot]),
    samplingDiagnostics: Effect.succeed({
      host: {
        cpuTimeMilliseconds: unavailableResource,
        fileDescriptorCount: unavailableResource,
        observedPeakRssBytes: unavailableResource,
      },
      observedAtMilliseconds: [],
      retainedSampleCount: 0,
      sampleCount: 0,
    }),
    standardError: Stream.empty,
    standardOutput: Stream.make(new Uint8Array(marker)),
    terminalControl: {
      close: notImplemented,
      resize: notImplemented,
      signal: notImplemented,
      write: notImplemented,
    },
    treeId: "tree_output_test",
  };
};

/** A PTY that prints `marker`, says so through `printed`, and runs until its Node stops. */
const runningProcess = (
  printed: Deferred.Deferred<true>,
): ManagedInteractiveTerminalProcess => ({
  ...printingProcess(),
  exit: Effect.never,
  standardOutput: Stream.concat(
    Stream.make(new Uint8Array(marker)),
    Stream.fromEffectDrain(Deferred.succeed(printed, true)),
  ),
});

const unusedManager: ProcessResourceManagerService = {
  activeCount: Effect.succeed(0),
  health: Effect.succeed(unavailableProcessResourceManagerHealth),
  refresh: Effect.void,
  spawn: notImplemented,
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
  function* (paths: ResolvedProfilePaths) {
    const database = yield* acquireDatabase(paths);
    seedTerminal(paths);
    const state = yield* makeState(database);
    yield* superviseLiveTerminalProcess(state, terminalId, printingProcess());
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
    runningProcess(printed),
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
      note("closed").pipe(Effect.andThen(Deferred.succeed(exited, cleanExit))),
    );
    const printed = yield* Deferred.make<true>();
    const state = {
      ...(yield* makeState(database, records)),
      scope: terminals,
    };
    yield* superviseLiveTerminalProcess(state, terminalId, {
      ...runningProcess(printed),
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
        expect(databaseFilesHoldOutput(paths.databasePath, marker)).toBe(false);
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
        ).toEqual([marker.toString("utf8")]);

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
        const holding = tablesHoldingOutput(stored, marker);
        stored.close();
        expect(events).not.toContain("output");
        expect(events).toContain("exit");
        expect(holding).toEqual([]);
        expect(databaseFilesHoldOutput(paths.databasePath, marker)).toBe(false);
      }),
    30_000,
  );
});

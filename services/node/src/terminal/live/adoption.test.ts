import { Buffer } from "node:buffer";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Deferred, Effect, FileSystem, Layer, Logger, Ref } from "effect";
import { expect } from "vitest";

import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import {
  type ProcessResourceManagerAdopt,
  processResourceManagerAdopt,
  type ProcessResourceManagerWithAdoption,
} from "../../runtime/process/resource/contract/index.js";
import {
  ProcessResourceManager,
  unavailableProcessResourceManagerHealth,
} from "../../runtime/process/resource/index.js";
import { nodeDatabaseInternals } from "../../storage/database/index.js";
import { configureDatabase } from "../../storage/schema/index.js";
import { seedSessionTestWorkspace } from "../../testing/database.js";
import {
  keptTerminalAdoption,
  keptTerminalRecord,
} from "../../testing/kept-terminal.js";
import {
  prepareLiveTerminalOperation,
  seedRunningLiveTerminal,
} from "../../testing/live-terminal.js";
import { profilePaths } from "../../testing/live-terminal-workspace.js";
import {
  runningTerminalProcess,
  terminalControlUnavailable,
  terminalOutputMarker,
} from "../../testing/terminal-process.js";
import {
  keptTerminalDirectory,
  type KeptTerminalRecords,
  makeKeptTerminalRecords,
} from "../kept/index.js";
import type {
  ScreenReplayData,
  TerminalScreenService,
} from "../screen/index.js";

import {
  type LiveTerminalRuntimeService,
  makeLiveTerminalRuntime,
} from "./service.js";

type Recorded = "absent" | "unreadable" | "valid";

type Adopted = {
  readonly generation: number;
  readonly nativeOperationSequence: number;
  readonly tokenIsRecorded: boolean;
};

const keptId = "terminal_adopted_kept";
const otherId = "terminal_adopted_other";

const unusedManager = {
  activeCount: Effect.succeed(0),
  health: Effect.succeed(unavailableProcessResourceManagerHealth),
  refresh: Effect.void,
  spawn: terminalControlUnavailable,
};

const inspectorLayer = RepositoryInspector.layer.pipe(
  Layer.provide(Layer.succeed(ProcessResourceManager, unusedManager)),
);

const managerAdopting = (
  adopt: ProcessResourceManagerAdopt,
): ProcessResourceManagerWithAdoption => ({
  ...unusedManager,
  [processResourceManagerAdopt]: adopt,
});

/**
 * A helper that answers each adoption with a Terminal that prints once and runs
 * on. It says it had sent `earlierOutputBytes` bytes of output to earlier Nodes
 * and, when it kept a replay tail, that the tail starts at `firstFrameIndex`.
 */
const helperAnswering = Effect.fn("LiveTerminalAdoptionTest.helper")(function* (
  earlierOutputBytes = 0n,
  firstFrameIndex?: bigint,
) {
  const printed = yield* Deferred.make<true>();
  const adopted = yield* Ref.make<readonly Adopted[]>([]);
  const adopt: ProcessResourceManagerAdopt = (input) =>
    Ref.update(adopted, (all) => [
      ...all,
      {
        generation: input.request.interactiveTerminal?.generation ?? -1,
        nativeOperationSequence:
          input.request.interactiveTerminal?.nativeOperationSequence ?? -1,
        tokenIsRecorded: Buffer.from(input.adoption.token).equals(
          Buffer.from(keptTerminalAdoption.token),
        ),
      },
    ]).pipe(
      Effect.as({
        ...runningTerminalProcess(printed),
        earlierOutputBytes,
        firstFrameIndex,
      }),
    );
  return { adopt, adopted, printed };
});

/** A helper that has no answer: its lease ended, or it refuses the token. */
const helperSilent: ProcessResourceManagerAdopt = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "transport_failed",
      "The Maia native process host refused the attachment.",
    ),
  );

const acquireDatabase = (paths: ResolvedProfilePaths) =>
  Effect.acquireRelease(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
    (resource) => resource.release.pipe(Effect.orDie),
  );

type RecordWriteInput = {
  readonly directory: string;
  readonly records: KeptTerminalRecords;
  readonly terminalId: string;
};

const writeUnreadableRecord = Effect.fn("LiveTerminalAdoptionTest.unreadable")(
  function* ({ directory, terminalId }: RecordWriteInput) {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem
      .makeDirectory(directory, { mode: 0o700, recursive: true })
      .pipe(Effect.orDie);
    yield* fileSystem
      .writeFileString(join(directory, `${terminalId}.json`), "{}", {
        mode: 0o600,
      })
      .pipe(Effect.orDie);
  },
);

const recordWriters: Record<
  Recorded,
  (
    input: RecordWriteInput,
  ) => Effect.Effect<void, NodeRuntimeError, FileSystem.FileSystem>
> = {
  absent: () => Effect.void,
  unreadable: writeUnreadableRecord,
  valid: ({ records, terminalId }) =>
    records.write(terminalId, keptTerminalRecord(terminalId)),
};

/** The earlier Node: its database holds each Terminal as running, and its records are on disk. */
const leaveTerminals = Effect.fn("LiveTerminalAdoptionTest.leave")(function* (
  paths: ResolvedProfilePaths,
  terminals: readonly (readonly [string, Recorded])[],
) {
  yield* Effect.scoped(acquireDatabase(paths));
  const database = new DatabaseSync(paths.databasePath);
  configureDatabase(database);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  terminals.forEach(([terminalId]) => {
    seedRunningLiveTerminal(database, terminalId);
  });
  database.close();
  const directory = keptTerminalDirectory(paths.stateDirectory);
  const records = yield* makeKeptTerminalRecords(directory);
  yield* Effect.forEach(
    terminals,
    ([terminalId, recorded]) =>
      recordWriters[recorded]({ directory, records, terminalId }),
    { discard: true },
  );
});

/** The next Node opens its database, with restart recovery, and builds its Terminal runtime. */
const startNode = Effect.fn("LiveTerminalAdoptionTest.start")(function* (
  paths: ResolvedProfilePaths,
  adopt: ProcessResourceManagerAdopt,
  screen?: TerminalScreenService,
) {
  const database = yield* acquireDatabase(paths);
  const records = yield* makeKeptTerminalRecords(
    keptTerminalDirectory(paths.stateDirectory),
  );
  const runtime = yield* makeLiveTerminalRuntime({
    database,
    inspector: yield* RepositoryInspector,
    manager: managerAdopting(adopt),
    records,
    ...(screen === undefined ? {} : { screen }),
  });
  return { database, records, runtime };
});

const storedSessions = (paths: ResolvedProfilePaths) => {
  const stored = new DatabaseSync(paths.databasePath, { readOnly: true });
  const sessions = stored
    .prepare(
      `SELECT terminal_id AS terminalId, state, cleanup_state AS cleanupState
       FROM terminal_live_sessions ORDER BY terminal_id`,
    )
    .all()
    .map((row) => ({
      cleanupState: String(row.cleanupState),
      state: String(row.state),
      terminalId: String(row.terminalId),
    }));
  stored.close();
  return sessions;
};

const withTemporaryProfile = <TValue, TError>(
  use: (paths: ResolvedProfilePaths) => Effect.Effect<TValue, TError>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "maia-terminal-adoption-",
      });
      return yield* use(profilePaths(root));
    }),
  ).pipe(Effect.provide(NodeFileSystem.layer));

const inProfile = <TValue, TError>(
  effect: Effect.Effect<
    TValue,
    TError,
    FileSystem.FileSystem | RepositoryInspector
  >,
) =>
  effect.pipe(
    Effect.provide(Layer.merge(inspectorLayer, NodeFileSystem.layer)),
  );

it.live(
  "takes back a recorded running Terminal with the storage's generation and last operation, and supervises it",
  () =>
    withTemporaryProfile((paths) =>
      inProfile(
        Effect.scoped(
          Effect.gen(function* () {
            const helper = yield* helperAnswering();
            yield* leaveTerminals(paths, [[keptId, "valid"]]);
            const node = yield* startNode(paths, helper.adopt);
            yield* Deferred.await(helper.printed);
            const read = yield* node.runtime.read({
              afterChunkCursor: "0",
              limit: 8,
              terminalId: keptId,
            });

            expect(yield* Ref.get(helper.adopted)).toEqual([
              {
                generation: 1,
                nativeOperationSequence: 1,
                tokenIsRecorded: true,
              },
            ]);
            expect(storedSessions(paths)).toEqual([
              { cleanupState: "pending", state: "running", terminalId: keptId },
            ]);
            expect(read.items).toHaveLength(1);
            expect(yield* node.records.ids).toEqual([keptId]);
          }),
        ),
      ),
    ),
  30_000,
);

it.live(
  "takes a Terminal back across a second restart with the record it kept",
  () =>
    withTemporaryProfile((paths) =>
      inProfile(
        Effect.gen(function* () {
          const helper = yield* helperAnswering();
          yield* leaveTerminals(paths, [[keptId, "valid"]]);
          yield* Effect.scoped(startNode(paths, helper.adopt));
          yield* Effect.scoped(startNode(paths, helper.adopt));

          expect(
            (yield* Ref.get(helper.adopted)).map(
              ({ generation, nativeOperationSequence }) => [
                generation,
                nativeOperationSequence,
              ],
            ),
          ).toEqual([
            [1, 1],
            [1, 1],
          ]);
          expect(storedSessions(paths).map(({ state }) => state)).toEqual([
            "running",
          ]);
        }),
      ),
    ),
  30_000,
);

it.live(
  "numbers the output of a Terminal taken back above every cursor the earlier Node issued and reports that output lost",
  () =>
    withTemporaryProfile((paths) =>
      inProfile(
        Effect.gen(function* () {
          const markerBytes = BigInt(terminalOutputMarker.byteLength);
          const earlier = yield* helperAnswering(0n);
          const later = yield* helperAnswering(markerBytes);
          yield* leaveTerminals(paths, [[keptId, "valid"]]);
          const readAfter = (
            runtime: LiveTerminalRuntimeService,
            after: string,
          ) =>
            runtime.read({
              afterChunkCursor: after,
              limit: 8,
              terminalId: keptId,
            });

          const before = yield* Effect.scoped(
            Effect.gen(function* () {
              const node = yield* startNode(paths, earlier.adopt);
              yield* Deferred.await(earlier.printed);
              return yield* readAfter(node.runtime, "0");
            }),
          );
          const after = yield* Effect.scoped(
            Effect.gen(function* () {
              const node = yield* startNode(paths, later.adopt);
              yield* Deferred.await(later.printed);
              return yield* readAfter(node.runtime, before.headChunkCursor);
            }),
          );

          expect({
            earlierHead: before.headChunkCursor,
            lostFrom: after.gap?.oldestAvailableCursor,
            newCursors: after.items.map((chunk) => chunk.cursor),
          }).toEqual({
            earlierHead: "1",
            lostFrom: String(markerBytes + 1n),
            newCursors: [String(markerBytes + 1n)],
          });
          expect(BigInt(after.headChunkCursor)).toBeGreaterThan(
            BigInt(before.headChunkCursor),
          );
        }),
      ),
    ),
  30_000,
);

it.live(
  "numbers the replayed output of a Terminal taken back from the helper's first frame index: a cursor inside the tail reads on, an older one is lost",
  () =>
    withTemporaryProfile((paths) =>
      inProfile(
        Effect.gen(function* () {
          const markerBytes = BigInt(terminalOutputMarker.byteLength);
          const helper = yield* helperAnswering(markerBytes * 5n, 1n);
          yield* leaveTerminals(paths, [[keptId, "valid"]]);

          const reads = yield* Effect.scoped(
            Effect.gen(function* () {
              const node = yield* startNode(paths, helper.adopt);
              yield* Deferred.await(helper.printed);
              const readAfter = (after: string) =>
                node.runtime.read({
                  afterChunkCursor: after,
                  limit: 8,
                  terminalId: keptId,
                });
              return {
                inside: yield* readAfter("1"),
                older: yield* readAfter("0"),
              };
            }),
          );

          expect({
            insideCursors: reads.inside.items.map((chunk) => chunk.cursor),
            insideGap: reads.inside.gap,
            olderFrom: reads.older.gap?.oldestAvailableCursor,
          }).toEqual({
            insideCursors: ["2"],
            insideGap: undefined,
            olderFrom: "2",
          });
        }),
      ),
    ),
  30_000,
);

it.live(
  "removes the record of a Terminal that is closing, not running, and adopts nothing",
  () =>
    withTemporaryProfile((paths) =>
      inProfile(
        Effect.scoped(
          Effect.gen(function* () {
            const helper = yield* helperAnswering();
            yield* leaveTerminals(paths, [[keptId, "valid"]]);
            yield* Effect.sync(() => {
              const database = new DatabaseSync(paths.databasePath);
              prepareLiveTerminalOperation(
                database,
                keptId,
                "terminal.session.close",
              );
              database.close();
            });
            const node = yield* startNode(paths, helper.adopt);

            expect(yield* Ref.get(helper.adopted)).toEqual([]);
            expect(yield* node.records.ids).toEqual([]);
          }),
        ),
      ),
    ),
  30_000,
);

(
  [
    ["a helper that does not answer", "valid", helperSilent],
    ["an unreadable record", "unreadable", undefined],
  ] as const
).forEach(([title, recorded, adopt]) => {
  it.live(
    `ends the Terminal as disconnected with its cleanup unknown, logs it and drops its record for ${title}`,
    () =>
      withTemporaryProfile((paths) =>
        inProfile(
          Effect.scoped(
            Effect.gen(function* () {
              const helper = yield* helperAnswering();
              const messages: unknown[] = [];
              const logger = Logger.make(({ message }) => {
                messages.push(message);
              });
              yield* leaveTerminals(paths, [[keptId, recorded]]);
              const node = yield* startNode(paths, adopt ?? helper.adopt).pipe(
                Effect.provide(Logger.layer([logger])),
              );

              expect(yield* Ref.get(helper.adopted)).toEqual([]);
              expect(storedSessions(paths)).toEqual([
                {
                  cleanupState: "unknown",
                  state: "disconnected",
                  terminalId: keptId,
                },
              ]);
              expect(yield* node.records.ids).toEqual([]);
              expect(JSON.stringify(messages)).toContain(
                "maia.node.terminal_not_adopted",
              );
            }),
          ),
        ),
      ),
    30_000,
  );
});

it.live(
  "goes on to the next Terminal when one cannot be taken back",
  () =>
    withTemporaryProfile((paths) =>
      inProfile(
        Effect.scoped(
          Effect.gen(function* () {
            const helper = yield* helperAnswering();
            yield* leaveTerminals(paths, [
              [keptId, "valid"],
              [otherId, "unreadable"],
            ]);
            const node = yield* startNode(paths, helper.adopt);
            yield* Deferred.await(helper.printed);

            expect(storedSessions(paths)).toEqual([
              { cleanupState: "pending", state: "running", terminalId: keptId },
              {
                cleanupState: "unknown",
                state: "disconnected",
                terminalId: otherId,
              },
            ]);
            expect(yield* node.records.ids).toEqual([keptId]);
          }),
        ),
      ),
    ),
  30_000,
);

it.live(
  "adopts nothing and spares nothing when a Terminal has no record",
  () =>
    withTemporaryProfile((paths) =>
      inProfile(
        Effect.scoped(
          Effect.gen(function* () {
            const helper = yield* helperAnswering();
            yield* leaveTerminals(paths, [[keptId, "absent"]]);
            yield* startNode(paths, helper.adopt);

            expect(yield* Ref.get(helper.adopted)).toEqual([]);
            expect(storedSessions(paths)).toEqual([
              {
                cleanupState: "unknown",
                state: "disconnected",
                terminalId: keptId,
              },
            ]);
          }),
        ),
      ),
    ),
  30_000,
);

it.live(
  "seeds adopted screen replay from the current database viewport and marks prior history truncated",
  () =>
    withTemporaryProfile((paths) =>
      inProfile(
        Effect.scoped(
          Effect.gen(function* () {
            const helper = yield* helperAnswering(0n);
            yield* leaveTerminals(paths, [[keptId, "valid"]]);
            // Resize stored session beyond launch geometry (80x24 -> 132x40) before restart.
            const database = new DatabaseSync(paths.databasePath);
            database
              .prepare(
                `UPDATE terminal_live_sessions
                 SET columns = 132, rows = 40
                 WHERE terminal_id = ?`,
              )
              .run(keptId);
            database.close();

            let captured: ScreenReplayData | undefined;
            const screen: TerminalScreenService = {
              evict: () => Effect.void,
              snapshot: (terminal, output) =>
                output.screenReplay(terminal).pipe(
                  Effect.map((replay) => {
                    captured = replay;
                    return {
                      altScreen: false,
                      cols: replay.headViewport?.columns ?? 80,
                      cursor: { col: 0, row: 0, visible: true },
                      cursorSeq: replay.head.toString(),
                      method: "terminal.screen" as const,
                      rows: [],
                      rowsCount: replay.headViewport?.rows ?? 24,
                      terminalId: terminal.id,
                      title: "",
                      truncated: replay.truncated,
                    };
                  }),
                ),
            };
            const node = yield* startNode(paths, helper.adopt, screen);
            yield* Deferred.await(helper.printed);
            const result = yield* node.runtime.screen({ terminalId: keptId });

            expect(captured?.initialViewport).toEqual({
              columns: 132,
              rows: 40,
            });
            expect(captured?.headViewport).toEqual({
              columns: 132,
              rows: 40,
            });
            expect(result.cols).toBe(132);
            expect(result.rowsCount).toBe(40);
            expect(result.truncated).toBe(true);
          }),
        ),
      ),
    ),
  30_000,
);

import type { ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, FileSystem, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import {
  makeContainedScriptRunner,
  type SetupContainment,
} from "../../session/worktree/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
} from "../../testing/database/index.js";
import {
  executeRoutineRequest,
  makeRoutineDatabaseOperations,
} from "../index.js";
import { makeRoutinePrecheck } from "../precheck/index.js";

import { makeRoutineScheduler } from "./scheduler.js";

/** The scheduler's precheck before a time fire (A6b), on the deterministic test clock. */
const START = "2026-10-03T10:00:00.000Z";

type FireRow = {
  readonly outcome: string;
  readonly reason: string;
  readonly scheduledAt: string;
  readonly sessionId: string;
};

const fires = (database: DatabaseSync): readonly FireRow[] =>
  database
    .prepare(
      `SELECT outcome, COALESCE(reason, '') AS reason, scheduled_at AS scheduledAt,
         COALESCE(session_id, '') AS sessionId
       FROM routine_fires ORDER BY sequence`,
    )
    .all() as unknown as readonly FireRow[];

/** A launcher that counts each fire it launches and names its Session and turn. */
const countingLauncher = () => {
  let launched = 0;
  return {
    count: () => launched,
    launch: () =>
      Effect.sync(() => {
        launched += 1;
        return {
          sessionId: `session_fire_${String(launched)}`,
          turnId: `turn_fire_${String(launched)}`,
        };
      }),
  };
};

type PrecheckLaunch = Parameters<SetupContainment>[0];

/**
 * A Node with a quarter-hour routine whose precheck runs `script` through the
 * contained script runner: the containment records each launch it confines,
 * and the test process manager runs the real script in the Workspace.
 */
const setupPrecheck = (
  script: string,
  timeoutSeconds = 30,
  afterClaim?: (database: DatabaseSync) => void,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(START));
    const root = yield* Effect.acquireRelease(
      Effect.promise(async () =>
        realpath(await mkdtemp(join(tmpdir(), "maia-precheck-"))),
      ),
      (folder) =>
        Effect.promise(() => rm(folder, { force: true, recursive: true })),
    );
    const workspace = join(root, "workspace");
    yield* Effect.promise(async () => {
      await mkdir(workspace);
      await writeFile(join(workspace, "precheck.sh"), script);
    });
    const database = makeSessionTestDatabase();
    seedSessionTestPrimaryCheckout(database, {
      path: workspace,
      workspaceId: "workspace_01",
    });
    const operations = makeRoutineDatabaseOperations(
      database,
      yield* Semaphore.make(1),
    );
    const contained: PrecheckLaunch[] = [];
    const spawned = yield* Deferred.make<true>();
    const processes = makeTestProcessResourceManager({
      admitRequest: (request) =>
        Deferred.succeed(spawned, true).pipe(Effect.as(request)),
    });
    const precheck = makeRoutinePrecheck({
      fileSystem: yield* FileSystem.FileSystem.pipe(
        Effect.provide(NodeFileSystem.layer),
      ),
      ready: Effect.void,
      run: makeContainedScriptRunner({
        contain: (launch) =>
          Effect.sync(() => {
            contained.push(launch);
            return {
              arguments_: launch.arguments_,
              executable: launch.executable,
            };
          }),
        environment: Object.fromEntries([
          ["PATH", process.env.PATH ?? "/usr/bin:/bin"],
        ]),
        fileSystem: yield* FileSystem.FileSystem.pipe(
          Effect.provide(NodeFileSystem.layer),
        ),
        manager: processes.manager,
      }),
      scratchRoot: root,
      workspace: operations.readPrecheckWorkspace,
    });
    const launches = countingLauncher();
    const scheduler = yield* makeRoutineScheduler({
      launch: launches.launch,
      precheck: precheck.run,
      stop: () => Effect.void,
      store: {
        ...operations,
        claimDueRoutineFires: (limit) =>
          operations.claimDueRoutineFires(limit).pipe(
            Effect.tap(({ claimed }) =>
              Effect.sync(() => {
                if (claimed.length > 0) afterClaim?.(database);
              }),
            ),
          ),
      },
    });
    const body = {
      commandId: "command_routine_create",
      name: "Quarter hour",
      precheck: { command: ["/bin/sh", "precheck.sh"], timeoutSeconds },
      schedule: { expression: "*/15 * * * *", timezone: "UTC" },
      template: {
        executor: "claude-code",
        projectId: "project_01",
        prompt: "Go.",
      },
    } as const;
    const services = { database: operations, routinePrecheck: precheck };
    const previewed = yield* executeRoutineRequest(services, {
      method: "routine.create.preview",
      parameters: body,
    });
    if (previewed.method !== "routine.create.preview")
      return yield* Effect.die("preview");
    const created = yield* executeRoutineRequest(services, {
      method: "routine.create.confirm",
      parameters: {
        ...body,
        inputDigest: previewed.inputDigest,
        proof: previewed.proof,
      },
    });
    if (created.method !== "routine.create.confirm")
      return yield* Effect.die("confirm");
    const loop = yield* Effect.forkChild(scheduler.run);
    return {
      contained,
      database,
      launches,
      loop,
      processes,
      routine: created.routine,
      scheduler,
      spawned,
      workspace,
    };
  });

const SLOT = "2026-10-03T10:15:00.000Z";

/** The first process the test manager started, once it exists: the spawn follows its admission by some turns of the event loop. */
const firstChild = (
  processes: ReadonlyMap<string, ChildProcess>,
): Effect.Effect<ChildProcess> =>
  Effect.suspend(() => {
    const [child] = processes.values();
    return child === undefined
      ? Effect.yieldNow.pipe(Effect.andThen(firstChild(processes)))
      : Effect.succeed(child);
  });

describe("routine precheck", () => {
  it.effect("lets the fire run when the contained precheck exits 0", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* setupPrecheck("exit 0\n");
        expect(node.routine.precheck?.digest).toMatch(/^sha256:[a-f0-9]{64}$/u);
        yield* TestClock.adjust("15 minutes");
        yield* node.scheduler.idle;
        expect(node.launches.count()).toBe(1);
        expect(fires(node.database)).toEqual([
          {
            outcome: "started",
            reason: "",
            scheduledAt: SLOT,
            sessionId: "session_fire_1",
          },
        ]);
        expect(node.contained).toHaveLength(1);
        expect(node.contained[0]).toMatchObject({
          arguments_: ["precheck.sh"],
          executable: yield* Effect.promise(() => realpath("/bin/sh")),
          gitCommonReadable: false,
          readOnlyWorktree: true,
          worktreeRoot: node.workspace,
        });
        yield* Fiber.interrupt(node.loop);
      }),
    ),
  );

  it.effect(
    "leaves due slots and prechecks waiting until the Project is restored",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* setupPrecheck("exit 0\n");
          const archive = (at = "") =>
            node.database
              .prepare(
                "UPDATE projects SET archived_at = NULLIF(?, '') WHERE project_id = 'project_01'",
              )
              .run(at);
          archive(START);
          yield* TestClock.adjust("31 minutes");
          yield* node.scheduler.idle;
          expect(fires(node.database)).toEqual([]);
          expect(node.contained).toEqual([]);
          expect(node.launches.count()).toBe(0);
          archive();
          yield* node.scheduler.tick;
          yield* node.scheduler.idle;
          expect(fires(node.database)).toMatchObject([
            { outcome: "started", scheduledAt: "2026-10-03T10:30:00.000Z" },
          ]);
          expect(node.contained).toHaveLength(1);
          expect(node.launches.count()).toBe(1);
          yield* Fiber.interrupt(node.loop);
        }),
      ),
  );

  it.effect(
    "rechecks the Project before a precheck if it was archived after the slot was claimed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* setupPrecheck("exit 0\n", 30, (database) => {
            database
              .prepare(
                "UPDATE projects SET archived_at = ? WHERE project_id = 'project_01'",
              )
              .run(SLOT);
          });
          yield* TestClock.adjust("15 minutes");
          yield* node.scheduler.idle;
          expect(node.contained).toEqual([]);
          expect(node.launches.count()).toBe(0);
          expect(fires(node.database)).toMatchObject([
            { outcome: "failed", reason: "workspace_unavailable" },
          ]);
          yield* Fiber.interrupt(node.loop);
        }),
      ),
  );

  it.effect(
    "records one skipped fire naming the precheck when it exits non-zero, and launches nothing",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* setupPrecheck("exit 3\n");
          yield* TestClock.adjust("15 minutes");
          yield* node.scheduler.idle;
          expect(node.launches.count()).toBe(0);
          expect(fires(node.database)).toEqual([
            {
              outcome: "skipped",
              reason: "precheck_skipped",
              scheduledAt: SLOT,
              sessionId: "",
            },
          ]);
          expect(node.contained).toHaveLength(1);
          yield* Fiber.interrupt(node.loop);
        }),
      ),
  );

  it.effect(
    "stops a precheck past its timeout and records the fire as failed, not run",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* setupPrecheck("exec sleep 30\n", 1);
          yield* TestClock.adjust("15 minutes");
          yield* Deferred.await(node.spawned);
          const child = yield* firstChild(node.processes.processes);
          yield* TestClock.adjust("2 seconds");
          yield* node.scheduler.idle;
          expect(node.launches.count()).toBe(0);
          expect(fires(node.database)).toEqual([
            {
              outcome: "failed",
              reason: "precheck_timeout",
              scheduledAt: SLOT,
              sessionId: "",
            },
          ]);
          yield* Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                if (child.exitCode !== null || child.signalCode !== null)
                  resolve();
                else
                  child.once("exit", () => {
                    resolve();
                  });
              }),
          );
          expect(child.signalCode ?? child.exitCode).not.toBe(0);
          yield* Fiber.interrupt(node.loop);
        }),
      ),
  );

  it.effect(
    "never runs a precheck whose script changed after its confirmation and fails the fire until it is confirmed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* setupPrecheck("exit 0\n");
          yield* Effect.promise(() =>
            writeFile(
              join(node.workspace, "precheck.sh"),
              "exit 0 # changed\n",
            ),
          );
          yield* TestClock.adjust("15 minutes");
          yield* node.scheduler.idle;
          expect(node.contained).toHaveLength(0);
          expect(node.launches.count()).toBe(0);
          expect(fires(node.database)).toEqual([
            {
              outcome: "failed",
              reason: "precheck_unconfirmed",
              scheduledAt: SLOT,
              sessionId: "",
            },
          ]);
          yield* Fiber.interrupt(node.loop);
        }),
      ),
  );

  it.effect(
    "fails a fire with a precheck on a Node without a contained script runner",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* setupPrecheck("exit 0\n");
          yield* Fiber.interrupt(node.loop);
          const bare = yield* makeRoutineScheduler({
            launch: node.launches.launch,
            stop: () => Effect.void,
            store: makeRoutineDatabaseOperations(
              node.database,
              yield* Semaphore.make(1),
            ),
          });
          yield* TestClock.adjust("15 minutes");
          yield* bare.tick;
          yield* bare.idle;
          expect(node.launches.count()).toBe(0);
          expect(fires(node.database)).toMatchObject([
            { outcome: "failed", reason: "precheck_failed" },
          ]);
        }),
      ),
  );
});

import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import {
  Clock,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Schema,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { MakeExecutorRuntimes } from "../../application/index.js";
import { claudeCodeRegistration } from "../../harness/claude/index.js";
import { codexCliRegistration } from "../../harness/codex/index.js";
import {
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../../harness/conversation/index.js";
import {
  makeTestProcessResourceManager,
  ProcessResourceManager,
} from "../../runtime/process/resource/index.js";
import { bubblewrapReady } from "../../session/index.js";
import type { SessionRuntimeAdmission } from "../../session/runtime/index.js";
import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "../../testing/built-interaction.js";
import { idleHostCapacity } from "../../testing/executor-node/index.js";
import { FAKE_EXECUTOR_RUNTIME_NAME } from "../../testing/executors/index.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../../testing/fake-executor-node.js";
import { readNodeDatabase } from "../../testing/restart-session.js";
import { holdRun } from "../../testing/test-echo/index.js";

/**
 * A whole Node in this process, stopped and started again over the same state
 * while a scheduled fire's work runs, and a precheck it runs in its contained
 * runner. The Node reads the test clock; a pump moves it one millisecond per
 * real wait so the Node's own short sleeps go on while the test waits on real
 * I/O, far below any schedule slot.
 */

const TIMEOUT_MILLISECONDS = 180_000;
const QUARTER_HOUR = { expression: "*/15 * * * *", timezone: "UTC" };

/** Whether this host runs bubblewrap with user namespaces; a host without them cannot contain a precheck, so it skips that case. */
const bubblewrapUsable =
  spawnSync("/usr/bin/bwrap", [
    "--ro-bind",
    "/",
    "/",
    "--unshare-user",
    "--unshare-pid",
    "/usr/bin/true",
  ]).status === 0;

/** A wait on the live clock, while the Node's own clock stands still. */
const realWait = (milliseconds: number) =>
  TestClock.withLive(Effect.sleep(milliseconds));

/**
 * Runs `effect`, which waits on real I/O, while a pump beside it moves the test
 * clock a millisecond per real wait. The effect runs in the caller's fiber, so
 * a Node it forks outlives the pump.
 */
const pumped = <TA, TE, TR>(effect: Effect.Effect<TA, TE, TR>) =>
  Effect.gen(function* () {
    const pump = yield* Effect.forkChild(
      Effect.forever(
        realWait(15).pipe(Effect.andThen(TestClock.adjust("1 millis"))),
      ),
    );
    return yield* effect.pipe(Effect.ensuring(Fiber.interrupt(pump)));
  });

/** Moves the test clock to `instant` in five-second steps, so every tick and sleep on the way runs. */
const advanceTo = (instant: string): Effect.Effect<void> =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      now >= Date.parse(instant)
        ? Effect.void
        : TestClock.adjust(Math.min(5000, Date.parse(instant) - now)).pipe(
            Effect.andThen(realWait(20)),
            Effect.andThen(advanceTo(instant)),
          ),
    ),
  );

/** An executor whose every turn, a resumed one too, runs until an interrupt. */
const holdingRuntime = (admission: SessionRuntimeAdmission, kind: string) =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "0.0.0-holding",
      openConversation: ({ activation }) =>
        Effect.succeed({
          binding: {
            runtimeSessionId: `${kind}_thread_${activation.sessionId}`,
            runtimeThreadId: `${kind}_thread_${activation.sessionId}`,
          },
          failure: Effect.never,
          prompt: (input) => holdRun(input.requestId),
        }),
      runtimeName: FAKE_EXECUTOR_RUNTIME_NAME,
    },
    { admission, requestIdFor: (turnId) => `hold.${turnId}` },
  );

const holdingExecutors: MakeExecutorRuntimes = (admission) =>
  Effect.gen(function* () {
    return [
      codexCliRegistration(yield* holdingRuntime(admission, "codex-cli")),
      claudeCodeRegistration(yield* holdingRuntime(admission, "claude-code")),
    ];
  });

/** The executable of every process the Node's process manager admitted for a Project command. */
type Launches = string[];

/** One Node start over `root`; `stop` closes its scope as a stop of the process would. */
const startNode = (
  root: string,
  input: {
    readonly executors?: MakeExecutorRuntimes;
    readonly launches?: Launches;
    /** Composes the Node as `maia-node` does: no source-candidate test authority. */
    readonly shipped?: true;
  },
) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const { executors, launches, shipped } = input;
    const processes = makeTestProcessResourceManager({
      admitRequest: (request) =>
        Effect.sync(() => {
          if (request.owner.kind === "execution-command")
            launches?.push(request.executable);
          return request;
        }),
    });
    yield* pumped(
      startFakeExecutorNode(root, executors, {
        capacity: idleHostCapacity,
        processResources: Layer.succeed(
          ProcessResourceManager,
          ProcessResourceManager.of(processes.manager),
        ),
        ...(shipped === true ? {} : { projectCommands: true }),
      }).pipe(Scope.provide(scope)),
    );
    return { stop: pumped(Scope.close(scope, Exit.void)) };
  });

const cli = (root: string, argv: readonly string[], input?: unknown) =>
  pumped(runInteractionTestCli(root, argv, input)).pipe(
    Effect.map(interactionCliResult),
  );

const idOf = Schema.decodeUnknownSync(
  Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String })) }),
);

/** A routine created the way a person does: preview, then confirm the piped preview. */
const createRoutine = (
  root: string,
  input: { readonly precheck?: readonly string[]; readonly prompt: string },
) =>
  Effect.gen(function* () {
    const [project] = idOf(yield* cli(root, ["project", "list"])).items;
    const preview = yield* cli(root, ["routine", "create", "--dry-run"], {
      commandId: "command_quarter_job",
      name: "quarter-job",
      ...(input.precheck === undefined
        ? {}
        : { precheck: { command: input.precheck, timeoutSeconds: 30 } }),
      schedule: QUARTER_HOUR,
      template: {
        executor: "claude-code",
        projectId: project?.id ?? "",
        prompt: input.prompt,
      },
    });
    yield* cli(root, ["routine", "create", "--confirm-stdin"], preview);
  });

/** A fire's columns; an absent reason or Session reads as an empty string. */
const fireRows = Schema.Array(
  Schema.Struct({
    outcome: Schema.String,
    reason: Schema.String,
    scheduledAt: Schema.String,
    sessionId: Schema.String,
  }),
);

const fires = (root: string) =>
  readNodeDatabase(root, (database) =>
    Schema.decodeUnknownSync(fireRows)(
      database
        .prepare(
          `SELECT outcome, COALESCE(reason, '') AS reason, scheduled_at AS scheduledAt,
             COALESCE(session_id, '') AS sessionId FROM routine_fires ORDER BY sequence`,
        )
        .all(),
    ),
  );

const turnRows = Schema.Array(
  Schema.Struct({
    commandId: Schema.String,
    resumes: Schema.Number,
    sessionId: Schema.String,
    state: Schema.String,
    turnId: Schema.String,
  }),
);

const turns = (root: string) =>
  readNodeDatabase(root, (database) =>
    Schema.decodeUnknownSync(turnRows)(
      database
        .prepare(
          `SELECT command_id AS commandId,
             (SELECT count(*) FROM session_turn_resumes AS resumes
              WHERE resumes.turn_id = turns.turn_id) AS resumes,
             session_id AS sessionId, state, turn_id AS turnId
           FROM session_turns AS turns ORDER BY sequence`,
        )
        .all(),
    ),
  );

const sessionStates = (root: string) =>
  readNodeDatabase(root, (database) =>
    database
      .prepare("SELECT state FROM sessions ORDER BY created_at, session_id")
      .all()
      .map((row) => String(row.state)),
  );

/** Reads `read` after each real wait, at most `attempts` times, until `holds` takes it, so the assertion sees the settled value. */
const settledRead = <TValue>(
  read: Effect.Effect<TValue>,
  holds: (value: TValue) => boolean,
  attempts = 400,
): Effect.Effect<TValue> =>
  read.pipe(
    Effect.flatMap((value) =>
      holds(value) || attempts <= 1
        ? Effect.succeed(value)
        : pumped(realWait(50)).pipe(
            Effect.andThen(settledRead(read, holds, attempts - 1)),
          ),
    ),
  );

const fixtureRoot = Effect.acquireRelease(
  Effect.promise(async () =>
    realpath(await mkdtemp("/tmp/maia-routine-restart-")),
  ),
  (root) => Effect.promise(() => rm(root, { force: true, recursive: true })),
);

describe("a scheduled fire across a real Node restart", () => {
  it.effect(
    "stays running while its resumed turn runs: the next slot skips, no second Session, and the slot after it fires once",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2027-01-04T09:58:00.000Z"));
        const root = yield* fixtureRoot;
        const first = yield* startNode(root, { executors: holdingExecutors });
        yield* pumped(setUpAsPerson(root, 4));
        yield* createRoutine(root, { prompt: "A long job." });
        yield* advanceTo("2027-01-04T10:00:06.000Z");
        const [fire] = yield* settledRead(fires(root), (rows) =>
          rows.some((row) => row.outcome === "started"),
        );
        expect(fire?.outcome).toBe("started");
        const started = yield* turns(root);
        expect(
          started.map(({ state }) => state),
          "the fire's first turn runs",
        ).toEqual(["running"]);

        yield* first.stop;
        yield* TestClock.setTime(Date.parse("2027-01-04T10:05:00.000Z"));
        const second = yield* startNode(root, { executors: holdingExecutors });
        const resumed = yield* settledRead(turns(root), (rows) =>
          rows.some(({ resumes, state }) => resumes > 0 && state === "running"),
        );
        expect(
          resumed.map(({ resumes, state, turnId }) => ({
            resumes,
            state,
            turnId,
          })),
          "the restart cut the first turn and the Node continued it as the same turn",
        ).toEqual([
          { resumes: 1, state: "running", turnId: started[0]?.turnId },
        ]);

        yield* advanceTo("2027-01-04T10:15:06.000Z");
        const skipped = yield* settledRead(
          fires(root),
          (rows) => rows.length >= 2,
        );
        expect(
          skipped.map(({ outcome, reason }) => [outcome, reason]),
          "the 10:15 slot skips: the fire still runs in its resumed turn",
        ).toEqual([
          ["started", ""],
          ["skipped", "overlap"],
        ]);
        expect(yield* sessionStates(root), "no second Session").toEqual([
          "running",
        ]);

        const live = resumed[0];
        const shown = Schema.decodeUnknownSync(
          Schema.Struct({
            session: Schema.Struct({ revision: Schema.String }),
          }),
        )(yield* cli(root, ["session", "show", live?.sessionId ?? ""]));
        yield* cli(root, [
          "session",
          "turn",
          "interrupt",
          live?.turnId ?? "",
          "--expected-session-revision",
          shown.session.revision,
        ]);
        yield* settledRead(turns(root), (rows) =>
          rows.every(({ state }) => state !== "running"),
        );

        yield* advanceTo("2027-01-04T10:30:06.000Z");
        const after = yield* settledRead(
          fires(root),
          (rows) => rows.length >= 3 && rows[2]?.outcome !== "launching",
        );
        expect(
          after.map(({ outcome, scheduledAt }) => [scheduledAt, outcome]),
          "the slot after the resumed turn ends fires once",
        ).toEqual([
          ["2027-01-04T10:00:00.000Z", "started"],
          ["2027-01-04T10:15:00.000Z", "skipped"],
          ["2027-01-04T10:30:00.000Z", "started"],
        ]);
        expect(
          new Set(after.flatMap(({ sessionId }) => sessionId || [])).size,
          "two Sessions in all, one per started fire",
        ).toBe(2);
        expect(
          yield* settledRead(
            sessionStates(root),
            (states) => states[0] === "stopped",
          ),
          "the first fire's Session gives its slot back once its resumed turn ends",
        ).toEqual(["stopped", "running"]);
        yield* second.stop;
      }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
    TIMEOUT_MILLISECONDS,
  );
});

/** Every way the probe can see or change the Git directory, each with its own exit code; exit 0 lets the fire run. */
const GIT_PROBE = [
  "[ -r README.md ] || exit 10",
  '[ -z "$(ls -A .git 2>/dev/null)" ] || exit 11',
  "cat .git/HEAD >/dev/null 2>&1 && exit 12",
  "cat .git/config >/dev/null 2>&1 && exit 13",
  "(echo x > .git/probe-written) 2>/dev/null && exit 14",
  "(echo x > probe-written) 2>/dev/null && exit 15",
  "exit 0",
  "",
].join("\n");

describe("a routine precheck in the Node's contained runner", () => {
  it.effect.skipIf(!bubblewrapUsable)(
    "sees an empty, read-only Git directory in the main checkout and writes nowhere",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2027-01-04T09:58:00.000Z"));
        const root = yield* fixtureRoot;
        const launches: Launches = [];
        const node = yield* startNode(root, { launches });
        yield* pumped(setUpAsPerson(root, 4));
        const repository = join(root, "repository");
        yield* Effect.promise(() =>
          writeFile(join(repository, "git-probe.sh"), GIT_PROBE),
        );
        yield* createRoutine(root, {
          precheck: ["/bin/sh", "git-probe.sh"],
          prompt: "Run when the probe passes.",
        });
        yield* advanceTo("2027-01-04T10:00:06.000Z");
        const [fire] = yield* settledRead(fires(root), (rows) =>
          rows.some((row) => row.outcome !== "launching"),
        );

        expect(
          launches.map((executable) => basename(executable)),
          "the precheck ran inside bubblewrap",
        ).toEqual(["bwrap"]);
        expect(
          [fire?.outcome, fire?.reason],
          "exit 0: the probe read nothing of the Git directory and wrote nowhere",
        ).toEqual(["started", ""]);
        const written = yield* Effect.promise(async () => [
          ...(await readdir(repository)),
          ...(await readdir(join(repository, ".git"))),
        ]);
        expect(written).not.toContain("probe-written");
        yield* node.stop;
      }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
    TIMEOUT_MILLISECONDS,
  );
});

describe("a Node composed as it ships (PROJECT-SETUP-SHIPPED)", () => {
  it.effect(
    "has the contained script runner that Project setup scripts and routine prechecks share",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2027-01-04T09:58:00.000Z"));
        const root = yield* fixtureRoot;
        const node = yield* startNode(root, { shipped: true });
        yield* pumped(setUpAsPerson(root, 4));
        yield* Effect.promise(() =>
          writeFile(join(root, "repository", "check.sh"), "exit 0\n"),
        );
        const [project] = idOf(yield* cli(root, ["project", "list"])).items;
        const preview = yield* pumped(
          runInteractionTestCli(root, ["routine", "create", "--dry-run"], {
            commandId: "command_checked_job",
            name: "checked-job",
            precheck: { command: ["/bin/sh", "check.sh"], timeoutSeconds: 30 },
            schedule: QUARTER_HOUR,
            template: {
              executor: "claude-code",
              projectId: project?.id ?? "",
              prompt: "Run when the check passes.",
            },
          }),
        );
        const host = yield* Effect.result(
          bubblewrapReady({
            fileSystem: yield* FileSystem.FileSystem.pipe(
              Effect.provide(NodeFileSystem.layer),
            ),
          }),
        );
        // A host that can run the runner previews the create; one that cannot,
        // such as macOS, refuses it at once with the cause, never as a Node
        // that has no runner.
        if (host._tag === "Success")
          expect(interactionCliResult(preview)).toMatchObject({
            method: "routine.create.preview",
          });
        else expect(interactionCliError(preview)).toBe(host.failure.code);
        yield* node.stop;
      }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
    TIMEOUT_MILLISECONDS,
  );
});

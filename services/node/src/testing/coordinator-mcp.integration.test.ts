import { basename } from "node:path";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import {
  projectListResultSchema,
  receiptGetResultSchema,
  sessionCreateResultSchema,
  sessionObserveResultSchema,
  sessionResumeResultSchema,
  sessionShowResultSchema,
  sessionStartResultSchema,
  sessionStopResultSchema,
  turnInterruptResultSchema,
  turnSendResultSchema,
  turnShowResultSchema,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Deferred, Effect, Fiber, FileSystem } from "effect";
import { constVoid } from "effect/Function";
import { expect } from "vitest";

import {
  type RunDesktopNodeOptions,
  runDesktopNodeWithExecutors,
} from "../application/index.js";
import * as nodeEntry from "../index.js";
import { PROCESS_HOST_PROTOCOL_VERSION } from "../runtime/process/resource/index.js";

import {
  createInteractionTestRepository,
  interactionCliResult,
  interactionTestEnvironment,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
} from "./built-interaction.js";
import {
  type CoordinatorStep,
  type CoordinatorToolResult,
  startCoordinatorMcp,
} from "./coordinator-mcp.js";
import {
  FAKE_EXECUTOR_HOLD_MARKER,
  FAKE_EXECUTOR_RUNTIME_NAME,
  fakeExecutorAnswer,
  makeFakeExecutorRuntimes,
} from "./fake-executors.js";

/**
 * Usability budget of the Skill's loop: fan out two Codex and two Claude Code
 * Sessions, join them, interrupt one turn, stop and resume one Session, look
 * up a receipt. It measured 35 tool calls besides repeated polls, at most
 * 1.5 KiB per result and a 15 KiB tool list. Polls (the same call repeated
 * while a Session starts or a turn runs) depend on machine speed, so a hang
 * guard bounds them instead. A change that adds round trips or bloats a result fails
 * here first; raise a budget together with its reason in
 * docs/maia-swarm/usability-audit.md.
 */
const MAX_TOOL_CALLS = 35;
const MAX_TOOL_RESULT_BYTES = 2048;
const MAX_TOOL_LIST_BYTES = 40_960;

const nodeBundle = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const releaseManifest = fileURLToPath(
  new URL("../../dist/bin/maia-node.release.json", import.meta.url),
);

type Release = {
  readonly artifacts: readonly {
    readonly path: string;
    readonly role: string;
    readonly sha256: string;
  }[];
};

/**
 * The test process host the built interaction tests use: the macOS native
 * host of this build, or the cooperative Linux fixture.
 */
const processHostOptions: Effect.Effect<
  {
    readonly environment: readonly (readonly [string, string])[];
    readonly options: Partial<
      Pick<
        RunDesktopNodeOptions,
        "nativeProcessHostIdentity" | "nodeExecutablePath"
      >
    >;
  },
  unknown,
  FileSystem.FileSystem
> = Effect.gen(function* () {
  if (process.platform === "linux")
    return {
      environment: [["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE", "1"]],
      options: {},
    };
  const fs = yield* FileSystem.FileSystem;
  const release = JSON.parse(
    yield* fs.readFileString(releaseManifest),
  ) as Release;
  const helper = release.artifacts.find(
    (artifact) => artifact.role === "native-helper",
  );
  if (helper === undefined)
    return yield* Effect.fail(new Error("No native process host built."));
  return {
    environment: [],
    options: {
      nativeProcessHostIdentity: {
        basename: basename(helper.path),
        protocolVersion: PROCESS_HOST_PROTOCOL_VERSION,
        sha256: helper.sha256,
        targetTriple: "darwin-arm64" as const,
      },
      nodeExecutablePath: nodeBundle,
    },
  };
});

/** Sets test-mode variables for the in-process Node and restores them after. */
const withTestMode = (variables: readonly (readonly [string, string])[]) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const all = [["MAIA_NODE_TEST_MODE", "1"], ...variables] as const;
      const previous = all.map(([name]) => [name, process.env[name]] as const);
      all.forEach(([name, value]) => {
        process.env[name] = value;
      });
      return previous;
    }),
    (previous) =>
      Effect.sync(() => {
        previous.forEach(([name, value]) => {
          if (value === undefined) Reflect.deleteProperty(process.env, name);
          else process.env[name] = value;
        });
      }),
  );

/** A whole Node in this process whose vendor executors are the fakes. */
const startNode = (root: string) =>
  Effect.gen(function* () {
    const host = yield* processHostOptions;
    yield* withTestMode(host.environment);
    const ready = yield* Deferred.make<true>();
    const stdout = { text: "" };
    const node = yield* Effect.acquireRelease(
      runDesktopNodeWithExecutors(
        {
          ...host.options,
          io: {
            stderr: constVoid,
            stdout: (text) => {
              stdout.text += text;
              if (stdout.text.includes('"maia.node-api.ready"'))
                Deferred.doneUnsafe(ready, Effect.succeed(true));
            },
          },
          profile: interactionTestProfile,
          runtimeRootOverride: root,
          version: "0.0.0-coordinator-test",
        },
        makeFakeExecutorRuntimes,
      ).pipe(Effect.forkChild),
      Fiber.interrupt,
    );
    yield* Deferred.await(ready).pipe(
      Effect.raceFirst(
        Fiber.join(node).pipe(
          Effect.andThen(
            Effect.fail(new Error("Node ended before readiness.")),
          ),
        ),
      ),
      Effect.timeout("8 seconds"),
    );
  });

/** What a person does once: add the repository and two accounts. */
const setUpAsPerson = (root: string) =>
  Effect.gen(function* () {
    const repository = yield* createInteractionTestRepository(root);
    interactionCliResult(
      yield* runInteractionTestCli(root, ["project", "add", repository]),
    );
    yield* Effect.forEach(
      [
        ["codex-1", "codex-cli"],
        ["claude-1", "claude-code"],
      ] as const,
      ([name, executor]) =>
        runInteractionTestCli(root, [
          "connection",
          "create",
          "--name",
          name,
          "--executor",
          executor,
          "--root",
          "maia-managed",
        ]).pipe(Effect.map(interactionCliResult)),
      { discard: true },
    );
  });

const succeeded = (result: CoordinatorToolResult): unknown => {
  expect(result.isError, JSON.stringify(result.value)).toBe(false);
  return result.value;
};

type Mcp = Effect.Success<ReturnType<typeof startCoordinatorMcp>>;

/** Hang guard of one poll: far above a slow Session start, never an assertion. */
const POLL_DEADLINE = "30 seconds";
const POLL_PAUSE = "20 millis";

/** Re-reads a Session, as the Skill says, until it runs; returns its revision. */
const untilRunning = (mcp: Mcp, sessionId: string) => {
  const read: Effect.Effect<string, unknown> = Effect.gen(function* () {
    const { session } = sessionShowResultSchema.parse(
      succeeded(yield* mcp.call("session_show", { sessionId })),
    );
    if (session.state === "running") return session.revision;
    yield* Effect.sleep(POLL_PAUSE);
    return yield* read;
  });
  return read.pipe(Effect.timeout(POLL_DEADLINE));
};

/** Re-reads a turn until it runs; returns the Session revision an interrupt takes. */
const untilTurnRuns = (mcp: Mcp, turnId: string) => {
  const read: Effect.Effect<string, unknown> = Effect.gen(function* () {
    const { turn } = turnShowResultSchema.parse(
      succeeded(yield* mcp.call("turn_show", { turnId })),
    );
    if (turn.state === "running") return turn.sessionRevision;
    yield* Effect.sleep(POLL_PAUSE);
    return yield* read;
  });
  return read.pipe(Effect.timeout(POLL_DEADLINE));
};

/** Joins turns with bounded MCP waits, as the Skill tells a brain to; returns their states. */
const join = (mcp: Mcp, turnIds: readonly string[]) => {
  const wait: Effect.Effect<readonly string[], unknown> = Effect.gen(
    function* () {
      const waited = turnWaitResultSchema.parse(
        succeeded(
          yield* mcp.call("turn_wait", {
            mode: "all",
            turnIds,
            waitMilliseconds: 4000,
          }),
        ),
      );
      if (waited.satisfied) return waited.turns.map((turn) => turn.state);
      return yield* wait;
    },
  );
  return wait.pipe(Effect.timeout(POLL_DEADLINE));
};

const send = (
  mcp: Mcp,
  input: {
    readonly commandId: string;
    readonly revision: string;
    readonly sessionId: string;
    readonly text: string;
  },
) =>
  Effect.map(
    mcp.call("turn_send", {
      commandId: input.commandId,
      expectedRevision: input.revision,
      input: { text: input.text, type: "text" },
      sessionId: input.sessionId,
    }),
    (result) => turnSendResultSchema.parse(succeeded(result)).turn.id,
  );

const showTurn = (mcp: Mcp, turnId: string) =>
  Effect.map(
    mcp.call("turn_show", { turnId }),
    (result) => turnShowResultSchema.parse(succeeded(result)).turn,
  );

type ShownTurn = Effect.Success<ReturnType<typeof showTurn>>;

const answerOf = (turn: ShownTurn | undefined): string | undefined =>
  turn?.state === "completed" ? turn.responseText : turn?.state;

const EXECUTORS = [
  "codex-cli",
  "codex-cli",
  "claude-code",
  "claude-code",
] as const;

const fanOut = (mcp: Mcp, workspaceId: string) =>
  Effect.forEach(EXECUTORS, (executor, index) =>
    Effect.gen(function* () {
      const created = sessionCreateResultSchema.parse(
        succeeded(
          yield* mcp.call("session_create", {
            commandId: `create_${String(index)}`,
            executor,
            expectedRevision: "0",
            workspaceId,
          }),
        ),
      );
      return sessionStartResultSchema.parse(
        succeeded(
          yield* mcp.call("session_start", {
            commandId: `start_${String(index)}`,
            expectedRevision: created.session.revision,
            sessionId: created.session.id,
          }),
        ),
      ).session.id;
    }),
  );

const discoverWorkspace = (mcp: Mcp) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      succeeded(
        yield* mcp.call("project_list", { afterCursor: "0", limit: 10 }),
      ),
    ).items;
    if (project === undefined)
      return yield* Effect.fail(new Error("No Project."));
    const [workspace] = workspaceListResultSchema.parse(
      succeeded(
        yield* mcp.call("workspace_list", {
          afterCursor: "0",
          limit: 10,
          projectId: project.id,
        }),
      ),
    ).items;
    if (workspace === undefined)
      return yield* Effect.fail(new Error("No Workspace."));
    return workspace.id;
  });

/** Interrupts a stuck turn at its Session's revision, as turn_show reports it. */
const interruptStuckTurn = (mcp: Mcp, sessionId: string, revision: string) =>
  Effect.gen(function* () {
    const stuck = yield* send(mcp, {
      commandId: "send_stuck",
      revision,
      sessionId,
      text: `inspect everything ${FAKE_EXECUTOR_HOLD_MARKER}`,
    });
    const interrupted = turnInterruptResultSchema.parse(
      succeeded(
        yield* mcp.call("turn_interrupt", {
          commandId: "interrupt_stuck",
          expectedRevision: yield* untilTurnRuns(mcp, stuck),
          turnId: stuck,
        }),
      ),
    );
    expect(interrupted.turn.id).toBe(stuck);
    expect(yield* join(mcp, [stuck])).toEqual(["interrupted"]);
  });

/** Stops a finished worker with the revision its last turn reported, then resumes it. */
const stopAndResume = (mcp: Mcp, sessionId: string, revision: string) =>
  Effect.gen(function* () {
    const stopped = sessionStopResultSchema.parse(
      succeeded(
        yield* mcp.call("session_stop", {
          commandId: "stop_worker",
          expectedRevision: revision,
          sessionId,
        }),
      ),
    );
    expect(stopped.session.state).toBe("stopped");
    sessionResumeResultSchema.parse(
      succeeded(
        yield* mcp.call("session_resume", {
          commandId: "resume_worker",
          expectedRevision: stopped.session.revision,
          sessionId,
        }),
      ),
    );
    const followUp = yield* send(mcp, {
      commandId: "send_follow_up",
      revision: yield* untilRunning(mcp, sessionId),
      sessionId,
      text: "continue",
    });
    yield* join(mcp, [followUp]);
    expect(answerOf(yield* showTurn(mcp, followUp))).toBe(
      fakeExecutorAnswer("claude-code", "continue"),
    );
  });

/** The Skill's loop, every step through `maia mcp`. */
const runBrainLoop = (mcp: Mcp) =>
  Effect.gen(function* () {
    const sessionIds = yield* fanOut(mcp, yield* discoverWorkspace(mcp));
    const revisions = yield* Effect.forEach(sessionIds, (sessionId) =>
      untilRunning(mcp, sessionId),
    );
    const turnIds = yield* Effect.forEach(sessionIds, (sessionId, index) =>
      send(mcp, {
        commandId: `send_${String(index)}`,
        revision: revisions[index] ?? "",
        sessionId,
        text: `review package ${String(index)}`,
      }),
    );
    yield* join(mcp, turnIds);
    const answers = yield* Effect.forEach(turnIds, (turnId) =>
      showTurn(mcp, turnId),
    );
    expect(answers.map((turn) => answerOf(turn))).toEqual(
      EXECUTORS.map((executor, index) =>
        fakeExecutorAnswer(executor, `review package ${String(index)}`),
      ),
    );
    yield* interruptStuckTurn(
      mcp,
      sessionIds[0] ?? "",
      answers[0]?.sessionRevision ?? "",
    );
    yield* stopAndResume(
      mcp,
      sessionIds[2] ?? "",
      answers[2]?.sessionRevision ?? "",
    );
    const observed = sessionObserveResultSchema.parse(
      succeeded(yield* mcp.call("session_observe", {})),
    );
    expect(observed.items.map((item) => item.sessionId).toSorted()).toEqual(
      [...sessionIds].toSorted(),
    );
    const receipt = receiptGetResultSchema.parse(
      succeeded(yield* mcp.call("receipt_get", { commandId: "send_0" })),
    );
    expect(receipt.receipt.target.id).toBe(turnIds[0]);
  });

/** A poll repeats the call right before it, with the same arguments. */
const isPoll = (
  step: CoordinatorStep,
  index: number,
  calls: readonly CoordinatorStep[],
) => index > 0 && calls[index - 1]?.call === step.call;

const assertBudget = (steps: readonly CoordinatorStep[]) => {
  const calls = steps.filter((step) => step.method === "tools/call");
  const listed = steps.find((step) => step.method === "tools/list");
  expect(calls.filter((step) => step.isError)).toEqual([]);
  expect(
    calls.filter((step, index) => !isPoll(step, index, calls)).length,
  ).toBeLessThanOrEqual(MAX_TOOL_CALLS);
  expect(listed?.responseBytes).toBeLessThanOrEqual(MAX_TOOL_LIST_BYTES);
  expect(
    calls.filter((step) => step.responseBytes > MAX_TOOL_RESULT_BYTES),
  ).toEqual([]);
};

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "a brain fans out Codex and Claude Code workers through maia mcp within the usability budget",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-coord-",
      });
      yield* startNode(root);
      yield* setUpAsPerson(root);
      const mcp = yield* startCoordinatorMcp({
        cwd: root,
        environment: interactionTestEnvironment(root),
        profile: interactionTestProfile,
      });
      yield* mcp.listTools;
      yield* runBrainLoop(mcp);
      assertBudget(yield* mcp.steps);
      expect(Number(yield* mcp.close)).toBe(0);
    }).pipe(Effect.provide(interactionTestPlatform)),
  60_000,
);

it.live(
  "neither the package entry nor the maia-node executable can reach the fake executors",
  () =>
    Effect.gen(function* () {
      expect(Object.keys(nodeEntry)).not.toContain(
        "runDesktopNodeWithExecutors",
      );
      const bundle = yield* (yield* FileSystem.FileSystem).readFileString(
        nodeBundle,
      );
      expect(bundle).not.toContain(FAKE_EXECUTOR_RUNTIME_NAME);
      expect(bundle).not.toContain("runDesktopNodeWithExecutors");
    }).pipe(Effect.provide(interactionTestPlatform)),
);

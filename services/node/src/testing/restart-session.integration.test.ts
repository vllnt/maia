import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { connectNodeApi } from "@maiaos/sdk/node";
import {
  Clock,
  Config,
  ConfigProvider,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Metric,
  Option,
  Ref,
  Schedule,
  Schema,
  Scope,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { afterAll, beforeAll, describe, expect } from "vitest";

import type { MakeExecutorRuntimes } from "../application/index.js";
import {
  DEFAULT_DRAIN,
  type DrainClient,
  drainToIdle,
  RemoteInstallError,
} from "../remote/install/index.js";
import {
  describeError,
  liveOperations,
  type LivePlatform,
  runUpdate,
  type UpdateOperations,
  type UpdaterConfig,
  type UpdateReport,
} from "../remote/update/index.js";
import { processResourceLayer } from "../runtime/process/resource/index.js";

import {
  createInteractionTestRepository,
  interactionTestPlatform,
  interactionTestProfile,
} from "./built-interaction.js";
import {
  DUMMY_SESSION,
  loadDummySession,
  numberedLineCount,
  programOutput,
  type Read,
  readerAfter,
  readFrom,
  readUntilShown,
  type TerminalPages,
} from "./dummy-session-reader.js";
import { startFakeExecutorNode } from "./fake-executor-node.js";
import {
  FAKE_EXECUTOR_HOLD_MARKER,
  makeFakeExecutorRuntimes,
} from "./fake-executors.js";
import { idleHostCapacity } from "./host-capacity.js";
import {
  BUILD_TIMEOUT_MILLISECONDS,
  buildHelper,
  type BuiltHelper,
  describeHost,
} from "./linux-native-host.js";
import {
  allApprovalIds,
  answerAsPerson,
  approvalEvents,
  askingExecutors,
  call,
  nextOpenRequest,
  openRequests,
  queueMessage,
  receiptCount,
  resumeTurns,
  sessionTurns,
  setUpWorkspace,
  startAskingSession,
  startSession,
  turnQueue,
} from "./restart-session.js";
import {
  clearShipResult,
  recordShipResult,
  SAME_COMMIT_LIMIT,
  SHIP_RESULT_VARIABLE,
  type ShipInstall,
  type ShipResult,
  shipResult,
} from "./ship-result.js";

/**
 * What survives a real Node stop and start, in the order a person cares: a
 * program running in a Terminal, a message waiting behind a turn, a request
 * nobody answered yet, and a turn the stop cut in half. Each scenario starts a
 * whole Node in this process over the real Linux process host with kept
 * Terminals, stops it by closing its scope, and starts the next one over the
 * same state, so a Session the restart drops turns an assertion red.
 */

const TIMEOUT_MILLISECONDS = 150_000;
const SCENARIO_DEADLINE = "120 seconds";

/** Whether Terminals outlive the Node that started them: the property the first scenario proves. */
const KEEP_TERMINALS = true;

/** The program of the Terminal scenario: lines numbered from 1 at a fixed interval, so it runs on through the stop and the start. */
const TERMINAL_RUN = { id: "upgrade", lines: 2000 } as const;
const LINE_INTERVAL_MILLISECONDS = 5;
const programOf = (
  { id, lines }: { id: string; lines: number },
  intervalMilliseconds = LINE_INTERVAL_MILLISECONDS,
) =>
  `'${process.execPath}' '${DUMMY_SESSION}' terminal ${id} ${String(lines)} ${String(intervalMilliseconds)}\n`;
const PROGRAM = programOf(TERMINAL_RUN);

const QUEUED_MESSAGE = "Also name the migration tool.";

let helper: BuiltHelper;
/** The seconds the build of the process helper took, from this checkout's commit. */
let helperBuildSeconds = 0;

/** One start of a whole Node over the real process host; it stops when the scope ends. */
const startNode = (
  root: string,
  executors: MakeExecutorRuntimes = makeFakeExecutorRuntimes,
  keepTerminals = KEEP_TERMINALS,
) =>
  processResourceLayer({
    keepTerminals,
    nativeProcessHostIdentity: helper.identity,
    nodeExecutablePath: helper.nodeExecutablePath,
  }).pipe(
    Effect.flatMap((processResources) =>
      startFakeExecutorNode(root, executors, {
        capacity: idleHostCapacity,
        processResources,
      }),
    ),
  );

type NodeCallOptions = {
  readonly messageId: string;
  readonly signal: AbortSignal;
};

type Client = Awaited<ReturnType<typeof connectNodeApi>>["client"];

let messages = 0;

/** The SDK client of the Node that serves the profile now, with the operator's credential. */
const connect = (root: string, profile = interactionTestProfile) =>
  call(async (signal) => {
    const { client } = await connectNodeApi({
      profile,
      runtimeRootOverride: root,
      signal,
    });
    return client;
  });

/** One SDK call with a message ID of its own. */
const via = <T>(
  client: Client,
  run: (client: Client, options: NodeCallOptions) => Promise<T>,
) =>
  call((signal) => {
    messages += 1;
    return run(client, {
      messageId: `message_upgrade_${String(messages)}`,
      signal,
    });
  });

const pagesOf = (client: Client): TerminalPages<Error> => ({
  read: (parameters) =>
    via(client, (node, options) => node.readTerminal(parameters, options)),
});

/** Whether `check` holds within `attempts` half seconds; a wait that runs out is a fact for the assertion, not a failure of the test. */
const reaches = <TError>(
  check: Effect.Effect<boolean, TError>,
  attempts: number,
): Effect.Effect<boolean> =>
  check.pipe(
    Effect.flatMap((holds) =>
      holds ? Effect.void : Effect.fail("not yet" as const),
    ),
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: attempts }),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

/**
 * Reads on from the reader's cursor until its text shows what the test waits
 * for. A read that fails goes again: a cursor the first Node issued can be
 * ahead of the numbering the next Node has taken in for a moment.
 */
const readOn = <TError>(
  pages: TerminalPages<TError>,
  reader: Read,
  shown: (text: string) => boolean,
): Effect.Effect<Read, TError> =>
  readFrom(pages, reader).pipe(
    Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 100 }),
    Effect.flatMap((read) =>
      shown(read.text)
        ? Effect.succeed(read)
        : Effect.sleep("50 millis").pipe(
            Effect.andThen(readOn(pages, read, shown)),
          ),
    ),
  );

const takeControl = Effect.fn("UpgradeSuite.takeControl")(function* (
  client: Client,
  terminalId: string,
  label: string,
) {
  const { terminal } = yield* via(client, (node, options) =>
    node.showTerminal({ terminalId }, options),
  );
  const requested = yield* via(client, (node, options) =>
    node.requestTerminalController(
      {
        commandId: `command_${label}_request`,
        requestedLeaseDurationMs: 30_000,
        terminalGeneration: 1,
        terminalId,
      },
      options,
    ),
  );
  if (requested.outcome !== "acknowledged") {
    return yield* Effect.die("The controller request was unknown.");
  }
  const acquired = yield* via(client, (node, options) =>
    node.acquireTerminalController(
      {
        commandId: `command_${label}_acquire`,
        controllerRequestId: requested.controllerRequest.id,
        expectedTerminalRevision: terminal.revision,
        terminalGeneration: 1,
        terminalId,
      },
      options,
    ),
  );
  if (acquired.outcome !== "acknowledged") {
    return yield* Effect.die("The controller acquire was unknown.");
  }
  return {
    controller: {
      epoch: acquired.lease.epoch,
      expiresAt: acquired.lease.expiresAt,
      id: acquired.lease.id,
      revision: acquired.lease.revision,
      terminalGeneration: 1,
      terminalId,
    },
    revision: acquired.receipt.terminalRevision,
  };
});

/** Creates the Terminal and types the dummy program into its shell, then gives the controller back. */
const startProgram = Effect.fn("UpgradeSuite.startProgram")(function* (
  client: Client,
  workspaceId: string,
  program = PROGRAM,
) {
  const created = yield* via(client, (node, options) =>
    node.createTerminal(
      {
        columns: 80,
        commandId: "command_upgrade_create",
        expectedRevision: "0",
        mode: "interactive",
        rows: 24,
        workspaceId,
      },
      options,
    ),
  );
  if (!("outcome" in created) || created.outcome !== "acknowledged") {
    const shown =
      "terminalId" in created
        ? yield* via(client, (node, options) =>
            node.showTerminal({ terminalId: created.terminalId }, options),
          ).pipe(Effect.option)
        : Option.none();
    const cleanup = Option.map(shown, ({ terminal }) =>
      "cleanup" in terminal ? terminal.cleanup : undefined,
    );
    return yield* Effect.die(
      `The Terminal create was not acknowledged; its cleanup: ${JSON.stringify(Option.getOrUndefined(cleanup))}.`,
    );
  }
  const terminalId = created.terminal.id;
  const { controller, revision } = yield* takeControl(
    client,
    terminalId,
    "upgrade_first",
  );
  const written = yield* via(client, (node, options) =>
    node.writeTerminalInput(
      {
        bytesBase64: Buffer.from(program).toString("base64"),
        commandId: "command_upgrade_write",
        controller,
        expectedTerminalRevision: revision,
        inputId: "input_upgrade_1",
        inputSequence: 1,
        terminalId,
      },
      options,
    ),
  );
  if (written.outcome !== "acknowledged") {
    return yield* Effect.die("The program write was unknown.");
  }
  const released = yield* via(client, (node, options) =>
    node.releaseTerminalController(
      {
        commandId: "command_upgrade_release",
        controller,
        expectedTerminalRevision: written.receipt.terminalRevision,
        terminalId,
      },
      options,
    ),
  );
  if (released.outcome !== "acknowledged") {
    return yield* Effect.die("The controller release was unknown.");
  }
  return terminalId;
});

/** Closes the Terminal through its controller, as a person at the Terminal would; what happened, as a word. */
const closeProgram = Effect.fn("UpgradeSuite.closeProgram")(function* (
  client: Client,
  terminalId: string,
) {
  const { controller, revision } = yield* takeControl(
    client,
    terminalId,
    "upgrade_end",
  );
  const closed = yield* via(client, (node, options) =>
    node.closeTerminal(
      {
        commandId: "command_upgrade_close",
        controller,
        expectedTerminalRevision: revision,
        terminalId,
      },
      options,
    ),
  );
  return closed.outcome;
});

/** The `pid.starttime` the program printed in its READY or DONE line. */
const printedIdentity = (
  text: string,
  word: "DONE" | "READY",
  id: string = TERMINAL_RUN.id,
): string | undefined =>
  new RegExp(`^${word} ${id}(?: \\d+)? (\\S+)$`, "m").exec(
    programOutput(text),
  )?.[1];

/** A program runs in a Terminal; the Node stops and a second starts over the same state; the program goes on and a reader goes on by cursor. */
const terminalScenario = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const root = yield* filesystem.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "maia-upgrade-terminal-",
  });
  const { processIdentity } = yield* loadDummySession;

  const beforeStop = yield* Effect.scoped(
    Effect.gen(function* () {
      yield* startNode(root);
      const workspaceId = yield* setUpWorkspace(root);
      const client = yield* connect(root);
      const terminalId = yield* startProgram(client, workspaceId);
      return yield* readUntilShown(
        pagesOf(client),
        readerAfter(terminalId),
        (text) => numberedLineCount(text) >= 100,
      );
    }),
  );

  return yield* Effect.scoped(
    Effect.gen(function* () {
      yield* startNode(root);
      const client = yield* connect(root);
      const pages = pagesOf(client);
      const pid = Number(
        printedIdentity(beforeStop.text, "READY")?.split(".")[0],
      );
      const runningAfterStart = yield* Effect.try({
        catch: (cause) => cause,
        try: () => processIdentity(pid),
      }).pipe(Effect.orElseSucceed(() => "no such process"));
      const resumed = readerAfter(beforeStop.terminalId, beforeStop.cursor);
      const afterStart = yield* readOn(pages, resumed, (text) =>
        text.includes("\nDONE "),
      ).pipe(
        Effect.timeout("45 seconds"),
        Effect.catch(() =>
          readFrom(pages, resumed).pipe(Effect.orElseSucceed(() => resumed)),
        ),
      );
      const closed = yield* closeProgram(client, beforeStop.terminalId).pipe(
        Effect.orElseSucceed(() => "not closed"),
      );
      return { afterStart, beforeStop, closed, runningAfterStart };
    }),
  );
});

/**
 * A person's message queues behind a turn whose worker asked a question; the
 * Node stops with both unanswered and a second starts. The cut turn continues
 * first and its worker asks again, which takes the kept request; the queued
 * message runs after it and asks anew, and a person answers each.
 */
const pendingWorkScenario = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const root = yield* filesystem.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "maia-upgrade-pending-",
  });

  const before = yield* Effect.scoped(
    Effect.gen(function* () {
      yield* startNode(root, askingExecutors);
      const started = yield* startAskingSession(root);
      yield* queueMessage(root, started.sessionId, QUEUED_MESSAGE);
      return {
        ...started,
        queue: yield* turnQueue(root, started.sessionId),
      };
    }),
  );
  const { asked, sessionId } = before;
  if (asked === undefined) {
    return yield* Effect.die("The worker never asked.");
  }

  const after = yield* Effect.scoped(
    Effect.gen(function* () {
      yield* startNode(root, askingExecutors);
      const queue = yield* turnQueue(root, sessionId);
      const dispatched = yield* reaches(
        Effect.map(
          sessionTurns(root),
          (turns) => turns[0]?.state === "running",
        ),
        30,
      );
      const open = yield* openRequests(root, sessionId);
      const answered = yield* answerAsPerson(root, asked, "SQLite").pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      const finished = yield* reaches(
        Effect.map(
          sessionTurns(root),
          (turns) => turns[0]?.state === "completed",
        ),
        30,
      );
      const askedAgain = yield* nextOpenRequest(root, sessionId);
      const answeredAgain =
        askedAgain !== undefined &&
        (yield* answerAsPerson(root, askedAgain, "PostgreSQL").pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
      const followedUp = yield* reaches(
        Effect.map(
          sessionTurns(root),
          (turns) => turns[1]?.state === "completed",
        ),
        30,
      );
      return {
        answered,
        answeredAgain,
        dispatched,
        finished,
        followedUp,
        open,
        queue,
      };
    }),
  );

  return {
    after,
    approvalIds: yield* allApprovalIds(root),
    asked,
    before,
    events: yield* approvalEvents(root, asked.approvalId),
    receipts: {
      answer: yield* receiptCount(root, "approval.respond"),
      request: yield* receiptCount(root, "approval.request"),
    },
    resumes: yield* resumeTurns(root),
    turns: yield* sessionTurns(root),
  };
});

/** A turn a start continued after a Node stop, which then completed. */
const resumedAndCompleted = (
  turns: readonly { readonly resumes: number; readonly state: string }[],
) => turns.some(({ resumes, state }) => resumes > 0 && state === "completed");

/** A turn is running when the Node stops; a second Node resumes it, and a third finds nothing to resume. */
const busyRestartScenario = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const root = yield* filesystem.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "maia-upgrade-busy-",
  });

  const first = yield* Effect.scoped(
    Effect.gen(function* () {
      yield* startNode(root);
      const sessionId = yield* setUpWorkspace(root).pipe(
        Effect.flatMap((workspaceId) =>
          startSession(
            root,
            workspaceId,
            `Work through the list. ${FAKE_EXECUTOR_HOLD_MARKER}`,
          ),
        ),
      );
      const running = yield* reaches(
        Effect.map(
          sessionTurns(root),
          (turns) => turns[0]?.state === "running",
        ),
        30,
      );
      return { running, sessionId };
    }),
  );

  const resumed = yield* Effect.scoped(
    Effect.gen(function* () {
      yield* startNode(root);
      return yield* reaches(
        Effect.map(sessionTurns(root), resumedAndCompleted),
        30,
      );
    }),
  );
  const afterSecondStart = yield* sessionTurns(root);

  const afterThirdStart = yield* Effect.scoped(
    Effect.gen(function* () {
      yield* startNode(root);
      yield* Effect.sleep("3 seconds");
      return yield* sessionTurns(root);
    }),
  );

  return { afterSecondStart, afterThirdStart, first, resumed };
});

/** One SDK method as a drain's call. */
const lift =
  <TParameters, TResult>(
    run: (
      parameters: TParameters,
      options: { readonly messageId: string },
    ) => Promise<TResult>,
  ) =>
  (parameters: TParameters, options: { readonly messageId: string }) =>
    call(() => run(parameters, options));

/** The Node's SDK calls a drain makes, as the bridge's client offers them. */
const drainClientOf = (client: Client): DrainClient => ({
  confirmHoldPlace: lift(client.confirmHoldPlace.bind(client)),
  confirmHoldRelease: lift(client.confirmHoldRelease.bind(client)),
  listHolds: lift(client.listHolds.bind(client)),
  listProjects: lift(client.listProjects.bind(client)),
  listSessions: lift(client.listSessions.bind(client)),
  listTurnQueue: lift(client.listTurnQueue.bind(client)),
  previewHoldPlace: lift(client.previewHoldPlace.bind(client)),
  previewHoldRelease: lift(client.previewHoldRelease.bind(client)),
});

/** A clock the scenario sets by hand for the updater alone; its sleeps, and the Node's clock, stay real. */
const settableClock = (live: Clock.Clock, at: { millis: number }) => {
  const nanos = () => BigInt(at.millis) * 1_000_000n;
  const clock: Clock.Clock = {
    currentTimeMillis: Effect.sync(() => at.millis),
    currentTimeMillisUnsafe: () => at.millis,
    currentTimeNanos: Effect.sync(nanos),
    currentTimeNanosUnsafe: nanos,
    monotonicTimeNanos: live.monotonicTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    sleep: (duration) => live.sleep(duration),
  };
  return clock;
};

const UPDATE_FROM = "1.0.0-canary.8";
const UPDATE_TO = "1.0.0-canary.9";
const UPDATER_START = 1_800_000_000_000;
const MINUTE = 60_000;

/** A failure inside an install, as the error the updater takes from one. */
const asInstallError = (error: unknown): RemoteInstallError =>
  error instanceof RemoteInstallError
    ? error
    : new RemoteInstallError({ code: "step_failed", message: String(error) });

/** One updater line per Node: name, outcome and detail. */
const reportLine = ({ nodes }: UpdateReport) =>
  nodes
    .map(
      ({ detail, name, outcome }) =>
        `${name}:${outcome}${detail === undefined ? "" : ` (${detail})`}`,
    )
    .join(",");

/**
 * A turn runs throughout while the real updater, with its state file, runs
 * the real drain against the Node over the SDK. The scenario sets the
 * updater's clock by hand and gives it no idle wait, so the real settle wait
 * is the one real delay. Before the cap the updater defers with no hold; at
 * the cap the drain holds, waits, releases and goes ahead, and the install's
 * restart stops this Node and starts the next. Then a second updater run and
 * a further Node start.
 */
const updateRestartScenario = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const root = yield* filesystem.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "maia-upgrade-update-",
  });
  const scratch = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp("/tmp/maia-upgrade-updater-")),
    (directory) =>
      Effect.promise(() => rm(directory, { force: true, recursive: true })),
  );
  const stateFile = join(scratch, "state.json");
  const savedState = Effect.promise(() =>
    readFile(stateFile, "utf8").catch(() => "none"),
  );

  const node = { current: yield* Scope.make(), starts: 0 };
  const startNext = Effect.gen(function* () {
    node.current = yield* Scope.make();
    yield* startNode(root).pipe(Scope.provide(node.current));
    node.starts += 1;
  });
  const stopNode = Effect.suspend(() => Scope.close(node.current, Exit.void));
  yield* Effect.addFinalizer(() => stopNode);

  const host = { installs: [] as boolean[], version: UPDATE_FROM };
  const restartAsked = yield* Deferred.make<true>();
  const restartDone = yield* Deferred.make<true>();
  const instance = () => `instance_${String(node.starts)}`;
  const operations: UpdateOperations = {
    assertNotPaused: Effect.void,
    crashes: () => Effect.succeed([]),
    install: (_target, { idleWait, restartBusy }) =>
      Effect.gen(function* () {
        host.installs.push(restartBusy);
        const cut = yield* Ref.make(0);
        yield* drainToIdle(
          drainClientOf(yield* connect(root)),
          `upgrade${String(host.installs.length)}`,
          {
            ...DEFAULT_DRAIN,
            ...(restartBusy ? { busyRestart: { cut } } : {}),
            idleWait,
          },
        );
        // The install's restart: the scenario stops this Node and starts the next.
        yield* Deferred.succeed(restartAsked, true);
        yield* Deferred.await(restartDone);
        host.version = UPDATE_TO;
        const busySessions = yield* Ref.get(cut);
        return {
          instanceId: instance(),
          ...(busySessions > 0 ? { busySessions } : {}),
        };
      }).pipe(Effect.mapError(asInstallError)),
    installedVersion: () => Effect.sync(() => host.version),
    ready: () => Effect.sync(() => ({ instanceId: instance() })),
    resolve: () => Effect.succeed(UPDATE_TO),
    rollBackCrashed: () => Effect.die("This scenario rolls nothing back."),
    stage: () => Effect.succeed("/staged/maia-node.release.json"),
  };
  const updaterTime = { millis: UPDATER_START };
  const updaterClock = settableClock(
    yield* Effect.clockWith((clock) => Effect.succeed(clock)),
    updaterTime,
  );
  /** One updater run at `millis` after the first one. */
  const updaterRun = (millis: number) =>
    Effect.suspend(() => {
      updaterTime.millis = UPDATER_START + millis;
      return runUpdate({
        config: {
          idleWaitMinutes: 0,
          nodes: [{ local: true, name: "a" }],
          soakMinutes: 60,
        },
        operations,
        stateFile,
      }).pipe(
        Effect.map(reportLine),
        Effect.provideService(Clock.Clock, updaterClock),
      );
    });
  const holds = Effect.flatMap(connect(root), (client) =>
    via(client, (sdk, options) => sdk.listHolds({ limit: 50 }, options)),
  ).pipe(
    Effect.map(({ items }) =>
      items.map(({ reason, running, state }) => ({ reason, running, state })),
    ),
  );

  yield* startNext;
  const sessionId = yield* setUpWorkspace(root).pipe(
    Effect.flatMap((workspaceId) =>
      startSession(
        root,
        workspaceId,
        `Work through the list. ${FAKE_EXECUTOR_HOLD_MARKER}`,
      ),
    ),
  );
  const running = yield* reaches(
    Effect.map(sessionTurns(root), (turns) => turns[0]?.state === "running"),
    30,
  );

  const beforeCap = yield* Effect.forEach(
    [0, 15 * MINUTE, 30 * MINUTE - 1],
    updaterRun,
  );
  const beforeCapState = yield* savedState;
  const beforeCapHolds = yield* holds;
  const beforeCapTurns = yield* sessionTurns(root);

  const forcedRun = yield* Effect.forkChild(updaterRun(30 * MINUTE));
  yield* Deferred.await(restartAsked);
  const atRestartHolds = yield* holds;
  const atRestartTurns = yield* sessionTurns(root);
  yield* stopNode;
  yield* startNext;
  yield* Deferred.succeed(restartDone, true);
  const forced = yield* Fiber.join(forcedRun);
  const afterForcedState = yield* savedState;
  const resumed = yield* reaches(
    Effect.map(sessionTurns(root), resumedAndCompleted),
    40,
  );
  const afterForcedTurns = yield* sessionTurns(root);

  const second = yield* updaterRun(35 * MINUTE);
  const afterSecondRunTurns = yield* sessionTurns(root);

  yield* stopNode;
  yield* startNext;
  yield* Effect.sleep("3 seconds");
  const afterFurtherStartTurns = yield* sessionTurns(root);

  const ofSession = (turns: typeof afterForcedTurns) =>
    turns.filter((turn) => turn.sessionId === sessionId);
  return {
    afterForced: ofSession(afterForcedTurns),
    afterForcedState,
    afterFurtherStart: ofSession(afterFurtherStartTurns),
    afterSecondRun: ofSession(afterSecondRunTurns),
    atRestart: { holds: atRestartHolds, turns: ofSession(atRestartTurns) },
    beforeCap: {
      holds: beforeCapHolds,
      reports: beforeCap,
      state: beforeCapState,
      turns: ofSession(beforeCapTurns),
    },
    forced,
    installs: host.installs,
    nodeStarts: node.starts,
    resumed,
    running,
    second,
  };
});

/** The program of the ship scenario: a line every 20 ms for 100 seconds, so it runs through the updates of every Node; the scenario closes its Terminal. */
const SHIP_RUN = { id: "ship", lines: 5000 } as const;
const SHIP_INTERVAL_MILLISECONDS = 20;
/** The lines a reader waits for before the update, and again after it. */
const SHIP_LINES = 40;

/** A test Node of the in-process rig; `keepTerminals` false is a Node whose update does not keep its Terminal. */
type ShipNode = { readonly keepTerminals: boolean; readonly name: string };

/** One test Node as the ship scenario uses it: how a client reaches it, and the Workspace its Terminal opens in. */
type ShipHost = {
  readonly connect: Effect.Effect<Client, Error>;
  readonly name: string;
  readonly workspaceId: string;
};

/**
 * What differs between the two ways a canary reaches the test Nodes: the
 * Nodes, the updater's operations over them, and what the result says of the
 * install. `operations` gets `readUpTo`, which reads a Node's Terminal up to
 * its swap, as a client attached to it does.
 */
type ShipRig<TContext> = {
  readonly hosts: readonly ShipHost[];
  /** The install path of the run and what it saw; the scenario reads it after the update. */
  readonly install: Effect.Effect<ShipInstall, never, TContext>;
  readonly intervalMilliseconds: number;
  readonly nodes: UpdaterConfig["nodes"];
  readonly operations: (
    readUpTo: (name: string) => Effect.Effect<void, RemoteInstallError>,
  ) => UpdateOperations<TContext>;
};

/** The instance a ship Node names after its latest start. */
const instance = (host: { name: string; starts: number }) =>
  `instance_${host.name}_${String(host.starts)}`;

/** The entry of the Node `name`; a name no rig has is a defect of the scenario. */
const named = <TEntry extends { readonly name: string }>(
  entries: readonly TEntry[],
  name: string,
) => {
  const found = entries.find((entry) => entry.name === name);
  return found === undefined
    ? Effect.die(`No test Node ${name}.`)
    : Effect.succeed(found);
};

/**
 * The stand-in rig, which CI runs: each Node is a whole Node in this process
 * over the real process host. Its install runs the real drain against the
 * Node over the SDK, then stops that Node and starts the next over the same
 * state. It installs nothing, so its result says `in-process-restart` and no
 * canary report takes it.
 */
const inProcessRig = (nodes: readonly ShipNode[]) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const hosts = yield* Effect.forEach(nodes, ({ keepTerminals, name }) =>
      Effect.gen(function* () {
        const root = yield* filesystem.makeTempDirectoryScoped({
          directory: "/tmp",
          prefix: `maia-ship-${name}-`,
        });
        const host = {
          current: yield* Scope.make(),
          name,
          starts: 0,
          version: UPDATE_FROM,
        };
        const start = Effect.gen(function* () {
          host.current = yield* Scope.make();
          yield* startNode(root, makeFakeExecutorRuntimes, keepTerminals).pipe(
            Scope.provide(host.current),
          );
          host.starts += 1;
        });
        const stop = Effect.suspend(() => Scope.close(host.current, Exit.void));
        yield* Effect.addFinalizer(() => stop);
        yield* start;
        const workspaceId = yield* setUpWorkspace(root);
        return { connect: connect(root), host, name, start, stop, workspaceId };
      }),
    );
    const rig: ShipRig<ChildProcessSpawner | FileSystem.FileSystem> = {
      hosts,
      install: Effect.succeed({ path: "in-process-restart" }),
      intervalMilliseconds: SHIP_INTERVAL_MILLISECONDS,
      nodes: nodes.map(({ name }) => ({ local: true as const, name })),
      operations: (readUpTo) => ({
        assertNotPaused: Effect.void,
        crashes: () => Effect.succeed([]),
        install: ({ name }, { idleWait }) =>
          Effect.gen(function* () {
            const {
              connect: reach,
              host,
              start,
              stop,
            } = yield* named(hosts, name);
            yield* drainToIdle(drainClientOf(yield* reach), `ship${name}`, {
              ...DEFAULT_DRAIN,
              idleWait,
            });
            yield* readUpTo(name);
            // The stand-in for the release swap: this Node stops and the next starts over the same state.
            yield* stop;
            yield* start;
            host.version = UPDATE_TO;
            return { instanceId: instance(host) };
          }).pipe(Effect.mapError(asInstallError)),
        installedVersion: ({ name }) =>
          Effect.map(named(hosts, name), ({ host }) => host.version),
        ready: ({ name }) =>
          Effect.map(named(hosts, name), ({ host }) => ({
            instanceId: instance(host),
          })),
        resolve: () => Effect.succeed(UPDATE_TO),
        rollBackCrashed: () => Effect.die("This scenario rolls nothing back."),
        stage: () => Effect.succeed("/staged/maia-node.release.json"),
      }),
    };
    return rig;
  });

/** The variable that hands the packed-install case its plan, as JSON; the recorded-canary command (`scripts/metrics/dx/canary.mjs`) sets it. */
const CANARY_PLAN_VARIABLE = "MAIA_NODE_CANARY_INSTALL";
const stagedRelease = Schema.Struct({
  /** The release manifest of the staged packages. */
  manifest: Schema.String,
  version: Schema.String,
});
/**
 * What the command staged for one run: the canary and the previous build of
 * the same commit, the scratch home that holds every file the installer
 * writes, the runtime folder of the run's own user service manager, and the
 * run's ID, which every profile and so every unit name carries.
 */
const canaryPlan = Schema.Struct({
  canary: stagedRelease,
  home: Schema.String,
  previous: stagedRelease,
  run: Schema.String,
  runtime: Schema.String,
});
const PACKED_NODES = ["a", "b"] as const;
/** The crash-loop case's own test Node: the update case leaves its Nodes on the canary. */
const CRASH_NODES = ["c"] as const;
/** A line every 200 ms: an install takes tens of seconds, and the helper replays the last 4,096 chunks its Node took (13 minutes of these lines) to the next Node. */
const PACKED_INTERVAL_MILLISECONDS = 200;
const PACKED_DEADLINE = "330 seconds";
const PACKED_TIMEOUT_MILLISECONDS = 360_000;

const listedIds = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({
        result: Schema.Struct({
          items: Schema.Array(Schema.Struct({ id: Schema.String })),
        }),
      }),
    }),
  ),
);

/** One call of the CLI a Node's install put on the host, as a person on that host makes it. */
const installedCli = (root: string, profile: string) =>
  Effect.fn("UpgradeSuite.installedCli")(function* (
    ...arguments_: readonly string[]
  ) {
    const spawner = yield* ChildProcessSpawner;
    return yield* spawner.string(
      ChildProcess.make(
        join(root, "current", "bin", "maia"),
        ["--profile", profile, ...arguments_, "--json"],
        { env: { ["XDG_RUNTIME_DIR"]: join(root, "run") }, extendEnv: true },
      ),
    );
  });

/**
 * The packed-install rig: the updater's own operations install the previous
 * build on each Node, then update it to the canary, both from the packed
 * packages of this commit. `resolve` and `stage` alone differ from a real
 * update: the canary comes from the plan's folder, not from a registry. The
 * Nodes run as units of the run's own user service manager, under its scratch
 * home, and the rig refuses any other home or manager. A first install that
 * fails ends the case with the installer's own words, which name each blocker
 * of a host it refuses. `names` names the test Nodes; each case of a run
 * takes its own, since a run's cases share its scratch home.
 */
const packedRig = (planText: string, names: readonly string[] = PACKED_NODES) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const plan = Schema.decodeUnknownSync(Schema.fromJsonString(canaryPlan))(
      planText,
    );
    if (
      !plan.home.startsWith("/tmp/") ||
      process.env.HOME !== plan.home ||
      process.env.XDG_RUNTIME_DIR !== plan.runtime
    ) {
      return yield* Effect.die(
        `${CANARY_PLAN_VARIABLE} names a scratch home under /tmp and a runtime folder; HOME and XDG_RUNTIME_DIR must be those two, so no install reaches the account's home or units.`,
      );
    }
    const config = {
      idleWaitMinutes: 0,
      nodes: names.map((name) => ({
        local: true as const,
        name,
        profile: `${plan.run}${name}`,
        root: join(plan.home, name),
        runtime: process.execPath,
      })),
      soakMinutes: 0,
    };
    const live = yield* liveOperations(
      config,
      join(plan.home, "updater.json"),
      {
        pauseFiles: [join(plan.home, "update-paused")],
      },
    );
    const hosts = yield* Effect.forEach(config.nodes, (node) =>
      Effect.gen(function* () {
        const { name, profile, root } = node;
        yield* live
          .install(node, {
            idleWait: Duration.zero,
            restartBusy: false,
            ...plan.previous,
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new Error(
                  `Node ${name} did not install ${plan.previous.version}: ${describeError(error)}`,
                ),
            ),
          );
        const { instanceId } = yield* live.ready(node, plan.previous.version);
        const work = join(plan.home, `work-${name}`);
        yield* filesystem.makeDirectory(work);
        const cli = installedCli(root, profile);
        yield* cli(
          "project",
          "register",
          yield* createInteractionTestRepository(work),
        );
        const [project] = listedIds(yield* cli("project", "list")).result.result
          .items;
        const [workspace] = listedIds(
          yield* cli("workspace", "list", "--project", project?.id ?? ""),
        ).result.result.items;
        return {
          before: { instanceId, version: plan.previous.version },
          connect: connect(join(root, "run", "maia"), profile),
          name,
          node,
          workspaceId: workspace?.id ?? "",
        };
      }),
    );
    /** What a Node answers after the update: at the canary's version, else at the previous one, else nothing. */
    const answerOf = (node: (typeof config.nodes)[number]) =>
      Effect.firstSuccessOf(
        [plan.canary.version, plan.previous.version].map((version) =>
          live
            .ready(node, version)
            .pipe(Effect.map(({ instanceId }) => ({ instanceId, version }))),
        ),
      ).pipe(Effect.option, Effect.map(Option.getOrUndefined));
    const rig: ShipRig<LivePlatform> = {
      hosts,
      install: Effect.forEach(hosts, ({ before, name, node }) =>
        Effect.map(answerOf(node), (after) => ({
          ...(after === undefined ? {} : { after }),
          before,
          node: name,
        })),
      ).pipe(
        Effect.map((reported) => ({
          canary: plan.canary.version,
          limit: SAME_COMMIT_LIMIT,
          path: "packed-local-canary" as const,
          previous: plan.previous.version,
          reported,
        })),
      ),
      intervalMilliseconds: PACKED_INTERVAL_MILLISECONDS,
      nodes: config.nodes,
      operations: (readUpTo) => ({
        assertNotPaused: live.assertNotPaused,
        crashes: live.crashes,
        install: (node, release) =>
          readUpTo(node.name).pipe(Effect.andThen(live.install(node, release))),
        installedVersion: live.installedVersion,
        ready: live.ready,
        resolve: () => Effect.succeed(plan.canary.version),
        rollBackCrashed: live.rollBackCrashed,
        stage: () => Effect.succeed(plan.canary.manifest),
      }),
    };
    return rig;
  });

/** One line of `git` output about this checkout, or `unknown` where `git` cannot say: the result then names no commit and is not clean, and the report refuses it. */
const git = (...arguments_: readonly string[]) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner;
    return (yield* spawner.string(
      ChildProcess.make("git", [...arguments_]),
    )).trim();
  }).pipe(Effect.orElseSucceed(() => "unknown"));

/**
 * A canary reaches test Nodes through the update run. Each Node has a live
 * Session: the dummy program in a Terminal. One real updater run, with its
 * state file and no soak, takes the rig's Nodes in config order, through the
 * rig's operations. The reader follows the output up to each Node's swap, as
 * a client attached to the Terminal does: the helper replays the last 4,096
 * chunks (1 MiB at most) its Node took to the next Node, and a reader further
 * behind gets that Node's `cursor_expired` gap. The update kept a Session when
 * the process its READY line named still runs afterwards and the reader, going
 * on by cursor, finds the output whole and still arriving.
 */
const shipScenario = <TError, TContext>(
  makeRig: Effect.Effect<ShipRig<TContext>, TError, Scope.Scope | TContext>,
) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const { evaluateOutput, processIdentity } = yield* loadDummySession;
    const scratch = yield* filesystem.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix: "maia-ship-updater-",
    });
    const rig = yield* makeRig;
    const watched = yield* Effect.forEach(rig.hosts, (host) =>
      Effect.gen(function* () {
        const client = yield* host.connect;
        const terminalId = yield* startProgram(
          client,
          host.workspaceId,
          programOf(SHIP_RUN, rig.intervalMilliseconds),
        );
        const read = yield* readUntilShown(
          pagesOf(client),
          readerAfter(terminalId),
          (text) => numberedLineCount(text) >= SHIP_LINES,
        );
        const ready = printedIdentity(read.text, "READY", SHIP_RUN.id);
        return { follow: { read }, host, name: host.name, ready };
      }),
    );
    const readUpTo = (name: string) =>
      Effect.gen(function* () {
        const { follow, host } = yield* named(watched, name);
        follow.read = yield* readFrom(
          pagesOf(yield* host.connect),
          follow.read,
        );
      }).pipe(Effect.mapError(asInstallError));

    const updateStarted = yield* Clock.currentTimeMillis;
    const report = yield* runUpdate({
      config: { idleWaitMinutes: 0, nodes: rig.nodes, soakMinutes: 0 },
      operations: rig.operations(readUpTo),
      stateFile: join(scratch, "state.json"),
    });
    const updateSeconds =
      ((yield* Clock.currentTimeMillis) - updateStarted) / 1000;

    const sessions = yield* Effect.forEach(watched, ({ follow, host, ready }) =>
      Effect.gen(function* () {
        const { read } = follow;
        const client = yield* host.connect;
        const pages = pagesOf(client);
        const running = yield* Effect.try({
          catch: (cause) => cause,
          try: () => processIdentity(Number(ready?.split(".")[0])),
        }).pipe(Effect.orElseSucceed(() => "no such process"));
        const sameProcess = ready !== undefined && running === ready;
        const resumed = readerAfter(read.terminalId, read.cursor);
        const after = sameProcess
          ? yield* readOn(
              pages,
              resumed,
              (text) => numberedLineCount(text) >= SHIP_LINES,
            ).pipe(
              Effect.timeout("20 seconds"),
              Effect.catch(() =>
                readFrom(pages, resumed).pipe(
                  Effect.orElseSucceed(() => resumed),
                ),
              ),
            )
          : resumed;
        yield* closeProgram(client, read.terminalId).pipe(Effect.ignore);
        const output = evaluateOutput(
          programOutput(read.text + after.text),
          SHIP_RUN,
          { final: false },
        );
        const evidence = {
          gaps: [read.gap, after.gap],
          linesAfterTheUpdate: numberedLineCount(after.text) >= SHIP_LINES,
          node: host.name,
          output: output.kind,
          readyBeforeTheUpdate: ready !== undefined,
          sameProcess,
        };
        return { detail: output.detail, evidence };
      }),
    );

    const result = shipResult({
      clean:
        (yield* git("status", "--porcelain", "--untracked-files=no")) === "",
      commit: yield* git("rev-parse", "HEAD"),
      install: yield* rig.install,
      nodes: rig.hosts.length,
      recordedAt: DateTime.formatIso(yield* DateTime.now),
      reports: [report],
      seconds: {
        build: Math.round(helperBuildSeconds * 1000) / 1000,
        update: updateSeconds,
      },
      sessions: sessions.map(({ evidence }) => ({
        kept:
          evidence.sameProcess &&
          evidence.linesAfterTheUpdate &&
          evidence.output === "ok" &&
          evidence.gaps.every((gap) => gap === undefined),
        live: evidence.readyBeforeTheUpdate,
      })),
    });
    return { report: reportLine(report), result, sessions };
  });

/**
 * Runs a ship scenario as a recorded run: it removes an earlier run's result
 * file before the scenario starts, writes the result when the scenario ends,
 * and reads the file back. `MAIA_NODE_SHIP_RESULT` names the file; unset, a
 * scratch file stands in, so every run of the suite proves the removal and
 * the write.
 */
const recorded = <
  TRun extends { readonly result: ShipResult },
  TError,
  TContext,
>(
  scenario: Effect.Effect<TRun, TError, TContext>,
) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const asked = yield* Config.option(Config.String(SHIP_RESULT_VARIABLE));
    const path = Option.isSome(asked)
      ? asked.value
      : join(
          yield* filesystem.makeTempDirectoryScoped({
            directory: "/tmp",
            prefix: "maia-ship-result-",
          }),
          "ship-result.json",
        );
    const file = ConfigProvider.layer(
      ConfigProvider.fromEnv({ env: { [SHIP_RESULT_VARIABLE]: path } }),
    );
    yield* filesystem.writeFileString(path, "an earlier run's result\n");
    yield* clearShipResult.pipe(Effect.provide(file));
    const cleared = !(yield* filesystem.exists(path));
    const run = yield* scenario;
    const written = yield* recordShipResult(run.result).pipe(
      Effect.provide(file),
    );
    const text = yield* filesystem.readFileString(written ?? "");
    return { ...run, cleared, written: JSON.parse(text) as unknown };
  });

/** The program of the crash-loop case: it runs through the update, the crashes and the rollback; the scenario closes its Terminal. */
const CRASH_RUN = { id: "crash", lines: 4000 } as const;
const CRASH_RULE = { crashLimit: 3, crashWindowMinutes: 10 } as const;
const CRASH_DEADLINE = "600 seconds";
const CRASH_TIMEOUT_MILLISECONDS = 660_000;

/** The main process of a test Node's unit, as its service manager reports it; 0 while none runs. */
const mainProcessOf = (profile: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner;
    const text = yield* spawner.string(
      ChildProcess.make("systemctl", [
        "--user",
        "show",
        "--property=MainPID",
        "--value",
        `maia-node-${profile}.service`,
      ]),
    );
    return Number(text.trim());
  });

/**
 * Kills the Node's main process as a crash does, then waits until its
 * service manager restarted it: a new main process, or a Node the service
 * manager no longer restarts. The kill is the crash; the unit's own stop
 * command records it in the crash ledger.
 */
const crashNode = (profile: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner;
    const killed = yield* mainProcessOf(profile);
    if (killed === 0) return yield* Effect.die(`No Node runs for ${profile}.`);
    yield* spawner.string(ChildProcess.make("kill", ["-KILL", String(killed)]));
    yield* reaches(
      Effect.map(
        Effect.provideService(
          mainProcessOf(profile),
          ChildProcessSpawner,
          spawner,
        ),
        (pid) => pid !== 0 && pid !== killed,
      ),
      60,
    );
    return killed;
  });

/**
 * A crash loop after an update, on Nodes of a real service manager: the
 * updater installs the packed canary on its own test Node, which holds a
 * live Session; the Node's main process is then killed `crashLimit` times,
 * and the unit records each crash. The next updater run reads the crashes
 * and returns the Node to the previous build. The rollback kept the Session
 * when the process its READY line named still runs and its output is whole
 * and still arriving.
 */
const crashLoopScenario = (planText: string) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const { evaluateOutput, processIdentity } = yield* loadDummySession;
    const scratch = yield* filesystem.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix: "maia-ship-updater-",
    });
    const rig = yield* packedRig(planText, CRASH_NODES);
    const [host] = rig.hosts;
    const [node] = rig.nodes;
    if (host === undefined || node === undefined || !("local" in node)) {
      return yield* Effect.die("The packed rig has no local test Node.");
    }
    const profile = node.profile ?? "";
    const client = yield* host.connect;
    const terminalId = yield* startProgram(
      client,
      host.workspaceId,
      programOf(CRASH_RUN, rig.intervalMilliseconds),
    );
    const follow = {
      read: yield* readUntilShown(
        pagesOf(client),
        readerAfter(terminalId),
        (text) => numberedLineCount(text) >= SHIP_LINES,
      ),
    };
    const ready = printedIdentity(follow.read.text, "READY", CRASH_RUN.id);
    const readUpTo = () =>
      Effect.gen(function* () {
        follow.read = yield* readFrom(
          pagesOf(yield* host.connect),
          follow.read,
        );
      }).pipe(Effect.mapError(asInstallError));
    const operations = rig.operations(readUpTo);
    const config = {
      ...CRASH_RULE,
      idleWaitMinutes: 0,
      nodes: [node],
      // The crash watch ends with the soak, and the crashes come after the first run.
      soakMinutes: 60,
    };
    const stateFile = join(scratch, "state.json");
    const updated = yield* runUpdate({ config, operations, stateFile });
    const killed = yield* Effect.forEach(
      Array.from({ length: CRASH_RULE.crashLimit }),
      () => crashNode(profile),
    );
    const crashes = yield* operations.crashes(node);
    const rolledBack = yield* runUpdate({ config, operations, stateFile });
    const after = {
      answered: yield* operations.ready(node, "0.0.0-canary.1").pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),
      crashes: yield* operations.crashes(node),
      installed: yield* operations.installedVersion(node),
    };

    const reached = yield* host.connect;
    const running = yield* Effect.try({
      catch: (cause) => cause,
      try: () => processIdentity(Number(ready?.split(".")[0])),
    }).pipe(Effect.orElseSucceed(() => "no such process"));
    const sameProcess = ready !== undefined && running === ready;
    const resumed = readerAfter(follow.read.terminalId, follow.read.cursor);
    const later = sameProcess
      ? yield* readOn(
          pagesOf(reached),
          resumed,
          (text) => numberedLineCount(text) >= SHIP_LINES,
        ).pipe(
          Effect.timeout("20 seconds"),
          Effect.catch(() =>
            readFrom(pagesOf(reached), resumed).pipe(
              Effect.orElseSucceed(() => resumed),
            ),
          ),
        )
      : resumed;
    yield* closeProgram(reached, terminalId).pipe(Effect.ignore);
    const output = evaluateOutput(
      programOutput(follow.read.text + later.text),
      CRASH_RUN,
      { final: false },
    );
    return {
      after,
      crashes,
      killed,
      reports: [reportLine(updated), reportLine(rolledBack)],
      session: {
        detail: output.detail,
        gaps: [follow.read.gap, later.gap],
        linesAfterTheRollback: numberedLineCount(later.text) >= SHIP_LINES,
        output: output.kind,
        sameProcess,
      },
    };
  });

/** Runs a scenario once, under the platform the in-process Node and the CLI need. */
const runScenario = <TValue, TError>(
  scenario: Effect.Effect<
    TValue,
    TError,
    ChildProcessSpawner | FileSystem.FileSystem | Scope.Scope
  >,
  deadline: Duration.Input = SCENARIO_DEADLINE,
): Promise<TValue> =>
  Effect.runPromise(
    scenario.pipe(
      Effect.timeout(deadline),
      Effect.scoped,
      Effect.provide(interactionTestPlatform),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

/** Runs a scenario the first time a test asks and hands every later test the same run, so two assertions about one restart share it. */
const once = <TValue>(run: () => Promise<TValue>): (() => Promise<TValue>) => {
  let started: Promise<TValue> | undefined;
  return () => {
    started ??= run();
    return started;
  };
};

const terminalRun = once(() => runScenario(terminalScenario));
const pendingWork = once(() => runScenario(pendingWorkScenario));
const busyRestart = once(() => runScenario(busyRestartScenario));
const updateRestart = once(() => runScenario(updateRestartScenario));
/** What the ship scenario saw of a Node whose Session the update kept. */
const kept = (node: string) => ({
  gaps: [undefined, undefined],
  linesAfterTheUpdate: true,
  node,
  output: "ok",
  readyBeforeTheUpdate: true,
  sameProcess: true,
});
const SHIP_NODES = [
  { keepTerminals: KEEP_TERMINALS, name: "a" },
  { keepTerminals: KEEP_TERMINALS, name: "b" },
] as const;
const ship = once(() =>
  runScenario(recorded(shipScenario(inProcessRig(SHIP_NODES)))),
);
const shipDropped = once(() =>
  runScenario(
    shipScenario(inProcessRig([{ keepTerminals: false, name: "a" }])),
  ),
);
const canaryPlanText = process.env[CANARY_PLAN_VARIABLE];
const describePacked = canaryPlanText === undefined ? describe.skip : describe;
const packedShip = once(() =>
  runScenario(
    recorded(shipScenario(packedRig(canaryPlanText ?? ""))),
    PACKED_DEADLINE,
  ),
);
const packedCrashLoop = once(() =>
  runScenario(crashLoopScenario(canaryPlanText ?? ""), CRASH_DEADLINE),
);

describeHost("What a Node stop and start keeps", () => {
  beforeAll(async () => {
    const started = performance.now();
    helper = await buildHelper();
    helperBuildSeconds = (performance.now() - started) / 1000;
  }, BUILD_TIMEOUT_MILLISECONDS);

  afterAll(async () => {
    await rm(helper.root, { force: true, recursive: true });
  });

  it.live(
    "keeps a program running in a Terminal, its output whole byte for byte from the first Node to the second",
    () =>
      Effect.gen(function* () {
        const { evaluateOutput } = yield* loadDummySession;
        const { afterStart, beforeStop } = yield* Effect.promise(terminalRun);
        const verdict = evaluateOutput(
          programOutput(beforeStop.text + afterStart.text),
          TERMINAL_RUN,
          { final: true },
        );
        const evidence = `${verdict.detail}; the first Node served ${String(numberedLineCount(beforeStop.text))} lines up to cursor ${beforeStop.cursor}; the second Node served ${String(numberedLineCount(afterStart.text))} lines from cursor ${afterStart.firstCursor ?? "none"} to ${afterStart.cursor}`;
        expect(
          { gaps: [beforeStop.gap, afterStart.gap], verdict: verdict.kind },
          evidence,
        ).toEqual({ gaps: [undefined, undefined], verdict: "ok" });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "keeps the process of that program: the second Node finds it running and its DONE line names the process of its READY line",
    () =>
      Effect.gen(function* () {
        const { afterStart, beforeStop, closed, runningAfterStart } =
          yield* Effect.promise(terminalRun);
        const started = printedIdentity(beforeStop.text, "READY");
        expect({
          closed,
          doneAfterTheStart:
            !beforeStop.text.includes("\nDONE ") &&
            printedIdentity(afterStart.text, "DONE") !== undefined,
          doneNamesTheStartedProcess:
            printedIdentity(afterStart.text, "DONE") === started,
          readyBeforeTheStop: started !== undefined,
          runningAfterTheStart: runningAfterStart === started,
        }).toEqual({
          closed: "acknowledged",
          doneAfterTheStart: true,
          doneNamesTheStartedProcess: true,
          readyBeforeTheStop: true,
          runningAfterTheStart: true,
        });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "keeps a queued message, which runs once as written after the cut turn continues and is connected to the turn it waited behind",
    () =>
      Effect.gen(function* () {
        const run = yield* Effect.promise(pendingWork);
        const [queuedTurnId] = run.before.queue.queued;
        const queuedTurns = run.turns.filter(
          ({ text }) => text === QUEUED_MESSAGE,
        );
        expect({
          answeredAgain: run.after.answeredAgain,
          followedUp: run.after.followedUp,
          heldAfterTheStart: [
            run.after.queue.active,
            ...run.after.queue.queued,
          ].includes(queuedTurnId),
          queuedBeforeTheStop: run.before.queue.queued.length,
          resumeTurns: run.resumes,
          runs: queuedTurns.map(
            ({ commandId, responseText, state, turnId }) => ({
              commandId,
              responseText,
              state,
              turnId,
            }),
          ),
          states: run.turns.map(({ state }) => state),
        }).toEqual({
          answeredAgain: true,
          followedUp: true,
          heldAfterTheStart: true,
          queuedBeforeTheStop: 1,
          resumeTurns: [
            { responseText: "codex-cli was told: SQLite", state: "completed" },
          ],
          runs: [
            {
              commandId: "command_queued_behind",
              responseText: "codex-cli was told: PostgreSQL",
              state: "completed",
              turnId: queuedTurnId,
            },
          ],
          states: ["completed", "completed"],
        });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "keeps an open request: a person answers it, and its worker gets the answer once",
    () =>
      Effect.gen(function* () {
        const run = yield* Effect.promise(pendingWork);
        expect({
          answered: run.after.answered,
          answerReceipts: run.receipts.answer,
          events: run.events,
          finished: run.after.finished,
          firstRequest: run.approvalIds[0],
          openAfterTheStart: run.after.open,
          pendingBeforeTheStop: run.asked.status,
          requestReceipts: run.receipts.request,
          told: run.turns.flatMap(({ responseText }) =>
            responseText?.includes("was told") === true ? [responseText] : [],
          ),
        }).toEqual({
          answered: true,
          // The continued turn's worker takes the kept request; the queued message's asks anew.
          answerReceipts: 2,
          events: ["approval.requested", "approval.resolved"],
          finished: true,
          firstRequest: run.asked.approvalId,
          openAfterTheStart: [run.asked],
          pendingBeforeTheStop: "pending",
          requestReceipts: 2,
          told: [
            "codex-cli was told: SQLite",
            "codex-cli was told: PostgreSQL",
          ],
        });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "continues a turn that was running at the stop as the same turn, once, with the note, and a third Node does not continue it again",
    () =>
      Effect.gen(function* () {
        const { afterSecondStart, afterThirdStart, first, resumed } =
          yield* Effect.promise(busyRestart);
        expect({
          busyAtTheStop: first.running,
          resumed,
          turnsAfterTheSecondStart: afterSecondStart.map(
            ({ note, resumes, sessionId, state }) => ({
              noted:
                note?.startsWith(
                  "Maia Node restarted, turn resumed: automatic resume 1 of",
                ) === true,
              resumes,
              sameSession: sessionId === first.sessionId,
              state,
            }),
          ),
          turnsAfterTheThirdStart: afterThirdStart.map(
            ({ resumes, state }) => ({ resumes, state }),
          ),
        }).toEqual({
          busyAtTheStop: true,
          resumed: true,
          turnsAfterTheSecondStart: [
            { noted: true, resumes: 1, sameSession: true, state: "completed" },
          ],
          turnsAfterTheThirdStart: [{ resumes: 1, state: "completed" }],
        });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "lets a turn run with no hold until the busy cap, then restarts the Node once at the cap, and the cut turn continues once with a note that names the update",
    () =>
      Effect.gen(function* () {
        const run = yield* Effect.promise(updateRestart);
        const view = (turns: typeof run.afterForced) =>
          turns.map(({ note, resumes, state }) => ({
            resumes,
            state,
            update:
              note?.includes(
                "An update restarted the Maia Node while this Session was busy",
              ) === true,
          }));
        const once = [{ resumes: 1, state: "completed", update: true }];
        expect({
          afterForced: view(run.afterForced),
          afterFurtherStart: view(run.afterFurtherStart),
          afterSecondRun: view(run.afterSecondRun),
          atRestart: { ...run.atRestart, turns: view(run.atRestart.turns) },
          beforeCap: {
            holds: run.beforeCap.holds,
            reports: run.beforeCap.reports,
            turns: view(run.beforeCap.turns),
          },
          forced: run.forced,
          installs: run.installs,
          nodeStarts: run.nodeStarts,
          resumed: run.resumed,
          running: run.running,
          second: run.second,
        }).toEqual({
          afterForced: once,
          afterFurtherStart: once,
          afterSecondRun: once,
          atRestart: {
            holds: [
              { reason: "Node update", running: "keep", state: "released" },
            ],
            turns: [{ resumes: 0, state: "running", update: false }],
          },
          beforeCap: {
            holds: [],
            reports: ["a:busy (busy)", "a:busy (busy)", "a:busy (busy)"],
            turns: [{ resumes: 0, state: "running", update: false }],
          },
          forced:
            "a:updated (restarted while busy after 30 minutes (busy Sessions: 1); those Sessions resume with a note)",
          installs: [false, false, false, true],
          nodeStarts: 3,
          resumed: true,
          running: true,
          second: "a:current",
        });
        expect(run.beforeCap.state).toContain(
          `"busy":{"since":${String(UPDATER_START)},"version":"${UPDATE_TO}"}`,
        );
        expect(run.afterForcedState).not.toContain('"busy"');
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "updates 2 Nodes to the canary through the updater run and the drain and drops no Session: each program is the same process, its output whole and still arriving",
    () =>
      Effect.gen(function* () {
        const { cleared, report, result, sessions, written } =
          yield* Effect.promise(ship);
        expect(
          {
            report,
            sessions: sessions.map(({ evidence }) => evidence),
            sessionsDropped: result.sessions.dropped,
            updates: result.updates,
          },
          sessions.map(({ detail }) => detail).join("; "),
        ).toEqual({
          report: "a:updated,b:updated",
          sessions: [kept("a"), kept("b")],
          sessionsDropped: 0,
          updates: { failedOrRolledBack: 0, updated: 2 },
        });
        expect(result.sessions).toEqual({ after: 2, before: 2, dropped: 0 });
        // The stand-in installs nothing and says so, so no canary report takes it.
        expect(result.install).toEqual({ path: "in-process-restart" });
        expect({ cleared, written }).toEqual({
          cleared: true,
          written: result,
        });
      }),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "counts the Session of a Node whose update does not keep its Terminal as dropped",
    () =>
      Effect.gen(function* () {
        const { report, result, sessions } = yield* Effect.promise(shipDropped);
        expect({
          report,
          sameProcess: sessions.map(({ evidence }) => evidence.sameProcess),
          sessions: result.sessions,
        }).toEqual({
          report: "a:updated",
          sameProcess: [false],
          sessions: { after: 0, before: 1, dropped: 1 },
        });
      }),
    TIMEOUT_MILLISECONDS,
  );
});

describePacked("What a packed canary installed by the updater keeps", () => {
  it.live(
    "installs the previous build on 2 Nodes, updates both to the packed canary through the updater's install step and drops no Session: each Node answers at the canary's version from a new process, and each program is the same process, its output whole and still arriving",
    () =>
      Effect.gen(function* () {
        const { cleared, report, result, sessions, written } =
          yield* Effect.promise(packedShip);
        const { install, sessions: counted, updates } = result;
        if (install.path !== "packed-local-canary") {
          return expect.fail("The result is not of a packed install.");
        }
        expect(
          {
            answered: install.reported.map(({ after, before, node }) => ({
              after: after?.version,
              before: before.version,
              newProcess:
                after !== undefined && after.instanceId !== before.instanceId,
              node,
            })),
            report,
            sessions: sessions.map(({ evidence }) => evidence),
            sessionsDropped: counted.dropped,
            updates,
          },
          sessions.map(({ detail }) => detail).join("; "),
        ).toEqual({
          answered: PACKED_NODES.map((node) => ({
            after: install.canary,
            before: install.previous,
            newProcess: true,
            node,
          })),
          report: "a:updated,b:updated",
          sessions: [kept("a"), kept("b")],
          sessionsDropped: 0,
          updates: { failedOrRolledBack: 0, updated: 2 },
        });
        expect(install.canary).not.toBe(install.previous);
        expect({ cleared, written }).toEqual({
          cleared: true,
          written: result,
        });
      }),
    PACKED_TIMEOUT_MILLISECONDS,
  );

  it.live(
    "rolls a canary that crashes 3 times under its service manager back to the previous build, and keeps the Session: the unit records each crash, the next updater run returns the Node, and the program is the same process, its output whole and still arriving",
    () =>
      Effect.gen(function* () {
        const run = yield* Effect.promise(packedCrashLoop);
        expect(
          {
            after: run.after,
            crashesRecorded: run.crashes.length >= CRASH_RULE.crashLimit,
            killed: run.killed.length,
            reports: run.reports.map((line) => line.split(" (")[0]),
            session: { ...run.session, detail: undefined },
          },
          `${run.reports.join("; ")}; ${run.session.detail}`,
        ).toEqual({
          after: { answered: true, crashes: [], installed: "0.0.0-canary.1" },
          crashesRecorded: true,
          killed: CRASH_RULE.crashLimit,
          reports: ["c:updated", "c:failed"],
          session: {
            detail: undefined,
            gaps: [undefined, undefined],
            linesAfterTheRollback: true,
            output: "ok",
            sameProcess: true,
          },
        });
        expect(run.reports[1]).toContain(
          "Rolled back 0.0.0-canary.2 to 0.0.0-canary.1 after 3 crashes in 10 min.",
        );
      }),
    CRASH_TIMEOUT_MILLISECONDS,
  );
});

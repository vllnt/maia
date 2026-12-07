import type { Turn } from "@maiaos/protocol";
import { Deferred, Effect, type Scope } from "effect";

import { NEUTRAL_HOSTNAME } from "../../../../scripts/harness-fixture-scan.mjs";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  makeSessionRuntimeAdmission,
  type SessionRuntimeAdmission,
} from "../../../session/runtime/index.js";
import { fakeExecutorRuntimes } from "../../../testing/fake-executors.js";
import type {
  ExecutorRegistration,
  ExecutorRegistry,
  ExecutorRuntimeService,
  ExecutorSessionActivationInput,
} from "../../conversation/index.js";
import { makeExecutorRegistry } from "../../registry/index.js";

import { makeRig, type Rig } from "./rig.js";
import { FIRST_SESSION, type Scenario, type Step } from "./scenarios.js";
import type { Trace, TraceEvent } from "./trace.js";

/** The fixture format, named in each file's header so a reader and a replay agree on it. */
export const FIXTURE_FORMAT = "maia.harness-replay/v1";

/** The Connection every driven Session names. */
export const REPLAY_CONNECTION = "connection_replay";

/** Fails a wait that never ends, so a broken adapter fails the test instead of hanging it. */
const WAIT_LIMIT = "20 seconds";

/** The time every driven turn carries; a replay reads no clock. */
const RECORDED_AT = "2026-01-01T00:00:00.000Z";

type Thread = {
  readonly runtimeSessionId: string;
  readonly runtimeThreadId: string;
};

type Session = {
  readonly id: string;
  live: boolean;
  readonly queue: Turn[];
  readonly runtimeTurns: Map<string, string>;
  thread?: Thread;
};

/**
 * Where a run happens and what stands behind its executor. The test executor
 * runs in the Node's own process on names of folders; a vendor adapter needs
 * real folders, and a process manager that records its process or replays one.
 */
export type World = {
  readonly access: ExecutorSessionActivationInput["access"];
  /**
   * Runs before the step that adds the `acted`-th driver line. A recording
   * waits for the process to go quiet, and a replay for the lines recorded
   * before that step, so both take the step at the same point.
   */
  readonly beforeStep: (
    trace: Trace,
    acted: number,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly folders: Pick<
    ExecutorSessionActivationInput,
    "nodePrivateRoot" | "runtimeDirectory" | "workingDirectory"
  >;
  /** What the header says beyond the kit's own fields. */
  readonly header: TraceEvent;
  readonly model?: string;
  readonly registry: (
    rig: Rig,
  ) => Effect.Effect<ExecutorRegistry, NodeRuntimeError, Scope.Scope>;
  /** Runs after the last step, before the driver reads the run's lines. */
  readonly settle: (trace: Trace) => Effect.Effect<void, NodeRuntimeError>;
  /** Runs once a native steer landed; a recording lets its model answer. */
  readonly steered: (trace: Trace) => Effect.Effect<void, NodeRuntimeError>;
};

type Run = {
  acted: number;
  readonly executorId: string;
  /** A turn a native steer joined to the running one, by the turn it would have been. */
  readonly joined: Map<string, string>;
  readonly registry: ExecutorRegistry;
  readonly rig: Rig;
  readonly runtime: ExecutorRuntimeService;
  readonly sessions: Map<string, Session>;
  readonly turnSessions: Map<string, Session>;
  readonly world: World;
};

type Of<TStep extends Step["do"]> = Extract<Step, { readonly do: TStep }>;

type Send = {
  readonly session: string;
  readonly text: string;
  readonly turn: string;
};

const note = (run: Run, event: TraceEvent) =>
  Effect.sync(() => {
    run.rig.trace.add(event);
  });

const turnOf = (sessionId: string, id: string, text: string): Turn => ({
  createdAt: RECORDED_AT,
  id,
  input: { text, type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId,
  sessionRevision: "1",
  state: "dispatching",
  updatedAt: RECORDED_AT,
});

/** What a completed turn recorded beyond its text, as fixture fields; none it did not report. */
const completionFields = (input: {
  readonly model?: string;
  readonly reportedSessionCostUsd?: number;
  readonly tokenUsage?: { readonly cacheWriteTokens?: number };
}): TraceEvent => ({
  ...(input.model === undefined ? {} : { model: input.model }),
  ...(input.reportedSessionCostUsd === undefined
    ? {}
    : { sessionCost: String(input.reportedSessionCostUsd) }),
  ...(input.tokenUsage?.cacheWriteTokens === undefined
    ? {}
    : { cacheWrite: String(input.tokenUsage.cacheWriteTokens) }),
});

/** The ledger callbacks of a Session's activation; each one is a line of the fixture. */
const turnOperations = (
  run: Run,
  session: Session,
): ExecutorSessionActivationInput["turns"] => {
  const ofTurn = (saw: string, turn: string, rest: TraceEvent = {}) =>
    note(run, { saw, session: session.id, turn, ...rest });
  return {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.sync(() => session.queue.shift()),
    onCompleted: (input) =>
      ofTurn("completed", input.turnId, {
        text: input.responseText,
        ...completionFields(input),
      }),
    onFailed: ({ reason, state, turnId }) =>
      ofTurn("failed", turnId, { reason, state }),
    onInterrupted: (turnId) => ofTurn("interrupted", turnId),
    onStarted: ({ runtimeTurnId, turnId }) =>
      Effect.sync(() => {
        session.runtimeTurns.set(turnId, runtimeTurnId);
      }).pipe(Effect.andThen(ofTurn("started", turnId))),
  };
};

const activationFor = (
  run: Run,
  session: Session,
  request: ExecutorSessionActivationInput["request"],
): ExecutorSessionActivationInput => ({
  ...run.world.folders,
  access: run.world.access,
  activationAttemptId: `launching:${session.id}`,
  commandId: `command_${session.id}`,
  executor: {
    connectionId: REPLAY_CONNECTION,
    kind: run.executorId,
    ...(run.world.model === undefined ? {} : { model: run.world.model }),
  },
  onFailed: (reason) =>
    note(run, { reason, saw: "session-failed", session: session.id }),
  onStarted: (binding) =>
    Effect.sync(() => {
      session.thread = binding;
      run.rig.trace.add({
        saw: "session-started",
        session: session.id,
        via: request.kind,
      });
    }),
  request,
  sessionId: session.id,
  turns: turnOperations(run, session),
  workspaceId: "workspace_replay",
});

const sessionOf = (run: Run, id: string): Session => {
  const known = run.sessions.get(id);
  if (known !== undefined) return known;
  const created: Session = {
    id,
    live: false,
    queue: [],
    runtimeTurns: new Map(),
  };
  run.sessions.set(id, created);
  return created;
};

/** Queues a turn, then starts the Session on its first turn or wakes it. */
const sendTurn = (run: Run, input: Send) =>
  Effect.gen(function* () {
    const session = sessionOf(run, input.session);
    run.turnSessions.set(input.turn, session);
    session.queue.push(turnOf(session.id, input.turn, input.text));
    if (session.live) return yield* run.runtime.wakeSession(session.id);
    session.live = true;
    yield* run.runtime.activateSession(
      activationFor(run, session, { kind: "start" }),
    );
  });

const sendStep = (run: Run, step: Of<"send">) => {
  const input = {
    session: step.session ?? FIRST_SESSION,
    text: step.text,
    turn: step.turn,
  };
  run.rig.trace.add({ do: "send", ...input });
  return sendTurn(run, input);
};

const interruptTurn = (run: Run, turn: string) => {
  const session = run.turnSessions.get(turn);
  const runtimeTurnId = session?.runtimeTurns.get(turn);
  return session === undefined || runtimeTurnId === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          `Turn ${turn} is not running.`,
        ),
      )
    : run.runtime.interruptRunningTurn({
        runtimeTurnId,
        sessionId: session.id,
      });
};

const interruptStep = (run: Run, step: Of<"interrupt">) => {
  run.rig.trace.add({ do: "interrupt", turn: step.turn });
  return interruptTurn(run, step.turn);
};

/** A turn has settled when its stream closes, the last thing the scheduler reports. */
const reached =
  ({ turn, until }: Of<"wait">) =>
  (event: TraceEvent): boolean =>
    event.turn === turn &&
    (until === "settled"
      ? event.saw === "stream" && event.event === "turn-completed"
      : event.saw === until);

const waitFor = (run: Run, wait: Of<"wait">) => {
  /* A turn a native steer joined to the running one settles as that turn does. */
  const step = { ...wait, turn: run.joined.get(wait.turn) ?? wait.turn };
  return run.rig.trace.until(reached(step)).pipe(
    Effect.timeoutOrElse({
      duration: WAIT_LIMIT,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            `The ${run.executorId} executor never reached ${step.until} on ${step.turn}.`,
          ),
        ),
    }),
  );
};

/** A question gets the step's text as its answer; any other request gets one approval. */
const answerApproval = (run: Run, step: Of<"answer">) => {
  const pending = run.rig.answers.get(step.turn);
  if (pending === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        `Turn ${step.turn} asked no approval.`,
      ),
    );
  const asked = run.rig.trace.events.findLast(
    ({ saw, turn }) => saw === "approval" && turn === step.turn,
  );
  run.rig.trace.add({ do: "answer", text: step.text, turn: step.turn });
  return Effect.asVoid(
    Deferred.succeed(
      pending,
      asked?.kind === "question"
        ? { answer: step.text, decision: "answer" }
        : { decision: "approve", forSession: false },
    ),
  );
};

/** Stops the Session's runtime and starts it again on the thread it recorded. */
const restartSession = (run: Run) =>
  Effect.gen(function* () {
    const session = sessionOf(run, FIRST_SESSION);
    const { id, thread } = session;
    if (thread === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          "No Session started before the restart.",
        ),
      );
    run.rig.trace.add({ do: "restart", session: id });
    yield* run.runtime.stopSession(id);
    yield* run.runtime.activateSession(
      activationFor(run, session, { kind: "resume", ...thread }),
    );
    yield* run.rig.trace.until(
      (event) => event.saw === "session-started" && event.via === "resume",
    );
  });

/** Hands the input to the running turn, which keeps its work: the path of an executor that declares `steer`. */
const steerNatively = (run: Run, step: Of<"steer">, session: string) =>
  Effect.gen(function* () {
    const runtimeTurnId = run.turnSessions
      .get(step.turn)
      ?.runtimeTurns.get(step.turn);
    const { delivery } = yield* run.runtime.steerRunningTurn({
      commandId: `command_steer_${step.next}`,
      message: step.text,
      runtimeTurnId: runtimeTurnId ?? "",
      sessionId: session,
    });
    run.joined.set(step.next, step.turn);
    run.rig.trace.add({
      saw: "steered",
      session,
      status: delivery,
      turn: step.turn,
    });
    yield* run.world.steered(run.rig.trace);
  });

/**
 * A steer takes the registry's path. Native: the input joins the running
 * turn. Otherwise the fallback sends the new input, then interrupts the
 * running turn. On a turn that has settled the fallback sends nothing: its
 * interrupt comes first, so either path meets the scheduler's refusal, which
 * the trace keeps in place of failing the run.
 */
const steerTurn = (run: Run, step: Of<"steer">) =>
  Effect.gen(function* () {
    const via = yield* run.registry.path(run.executorId, "steer");
    const { next, text, turn } = step;
    const session = run.turnSessions.get(turn)?.id ?? FIRST_SESSION;
    const settled = run.rig.trace.events.some(
      reached({ do: "wait", turn, until: "settled" }),
    );
    run.rig.trace.add({ do: "steer", session, text, turn, via });
    const steer =
      via === "native"
        ? steerNatively(run, step, session)
        : (settled
            ? Effect.void
            : sendTurn(run, { session, text, turn: next })
          ).pipe(Effect.andThen(interruptTurn(run, turn)), Effect.asVoid);
    yield* settled
      ? Effect.matchEffect(steer, {
          onFailure: ({ message }) =>
            note(run, { reason: message, saw: "steer-refused", session, turn }),
          onSuccess: () =>
            Effect.fail(
              makeNodeRuntimeError(
                "frame_invalid",
                `The ${run.executorId} executor steered ${turn}, which had settled.`,
              ),
            ),
        })
      : steer;
  });

/** A fork takes the registry's path: a new Session whose first turn carries the handoff. */
const forkSession = (run: Run, step: Of<"fork">) =>
  Effect.gen(function* () {
    const via = yield* run.registry.path(run.executorId, "fork");
    run.rig.trace.add({
      do: "fork",
      from: FIRST_SESSION,
      session: step.session,
      text: step.text,
      via,
    });
    yield* sendTurn(run, {
      session: step.session,
      text: step.text,
      turn: step.turn,
    });
  });

const act = (run: Run, step: Step): Effect.Effect<void, NodeRuntimeError> => {
  switch (step.do) {
    case "answer":
      return answerApproval(run, step);
    case "fork":
      return forkSession(run, step);
    case "interrupt":
      return Effect.asVoid(interruptStep(run, step));
    case "restart":
      return restartSession(run);
    case "send":
      return sendStep(run, step);
    case "steer":
      return steerTurn(run, step);
    case "wait":
      return waitFor(run, step);
  }
};

/** Every step but a wait adds one driver line; the world places it. */
const perform = (
  run: Run,
  step: Step,
): Effect.Effect<void, NodeRuntimeError> =>
  step.do === "wait"
    ? act(run, step)
    : Effect.suspend(() => {
        run.acted += 1;
        return run.world.beforeStep(run.rig.trace, run.acted);
      }).pipe(Effect.andThen(Effect.suspend(() => act(run, step))));

/** The capabilities an executor declares, sorted and comma separated. */
const declaredNames = (registry: ExecutorRegistry, executorId: string) =>
  Object.entries(
    registry.registrations.find(({ id }) => id === executorId)?.capabilities ??
      {},
  )
    .filter(([, declared]) => declared)
    .map(([name]) => name)
    .toSorted()
    .join(",");

/** Fails naming the executor and the capability a scenario needs and the executor does not declare. */
const requireCapabilities = (
  registry: ExecutorRegistry,
  executorId: string,
  scenario: Scenario,
) => {
  const declared = registry.registrations.find(
    ({ id }) => id === executorId,
  )?.capabilities;
  const lacking = (["turnStart", ...scenario.needs] as const).find(
    (need) => declared?.[need] !== true,
  );
  return lacking === undefined
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `The ${executorId} executor cannot run the ${scenario.name} scenario: it declares no ${lacking}.`,
        ),
      );
};

/** The stand-in executors store no launch credential, so they never ask for one. */
const noCredential = () =>
  Effect.die("A replay's stand-in executor mints no Session credential.");

/**
 * The test Node's executor registry, with the rig's streams and approvals
 * behind the test executor. `replace` puts a real adapter's registration in
 * place of the stand-in the test Node registers under the same id.
 */
export const makeRegistry = (
  rig: Rig,
  replace: (
    admission: SessionRuntimeAdmission,
  ) => Effect.Effect<
    readonly ExecutorRegistration[],
    NodeRuntimeError,
    Scope.Scope
  > = () => Effect.succeed([]),
) =>
  Effect.gen(function* () {
    const admission = yield* makeSessionRuntimeAdmission();
    const replaced = yield* replace(admission);
    const registrations = yield* fakeExecutorRuntimes(undefined, rig.streams)(
      admission,
      { approvals: rig.approvals, sessionCredential: noCredential },
    );
    return yield* makeExecutorRegistry([
      ...registrations.filter(
        ({ id }) => !replaced.some((each) => each.id === id),
      ),
      ...replaced,
    ]);
  });

/** Every executor id the test Node registers. */
export const registeredExecutors = Effect.scoped(
  makeRegistry(makeRig()).pipe(
    Effect.map(({ registrations }) => registrations.map(({ id }) => id)),
  ),
);

/** The world of the test executor: names of folders, no process, no pacing. */
const TEST_WORLD: World = {
  access: "read",
  beforeStep: () => Effect.void,
  folders: {
    nodePrivateRoot: "/private/maia",
    runtimeDirectory: "/private/run/maia/0000000000000000",
    workingDirectory: "/repositories/replay",
  },
  header: {},
  registry: (rig) => makeRegistry(rig),
  settle: () => Effect.void,
  steered: () => Effect.void,
};

/** A run of one scenario on one executor: the registry, its runtime and a rig that holds the header. */
const startRun = (executorId: string, scenario: Scenario, world: World) =>
  Effect.gen(function* () {
    const rig = makeRig();
    const registry = yield* world.registry(rig);
    const runtime = yield* registry.runtime(executorId);
    yield* requireCapabilities(registry, executorId, scenario);
    rig.trace.add({
      ...world.header,
      declares: declaredNames(registry, executorId),
      executor: executorId,
      format: FIXTURE_FORMAT,
      host: NEUTRAL_HOSTNAME,
      scenario: scenario.name,
    });
    const run: Run = {
      acted: 0,
      executorId,
      joined: new Map(),
      registry,
      rig,
      runtime,
      sessions: new Map(),
      turnSessions: new Map(),
      world,
    };
    return run;
  });

/**
 * Runs one scenario through the test Node's executor registry and answers the
 * lines of its fixture before redaction: a header, then each step the driver
 * took and each thing the adapter reported, in order. The scheduler, the
 * registry and the executor's adapter are the code under test.
 */
export const runScenario = Effect.fn("HarnessReplay.runScenario")(function* (
  executorId: string,
  scenario: Scenario,
  world: World = TEST_WORLD,
): Effect.fn.Return<readonly TraceEvent[], NodeRuntimeError, Scope.Scope> {
  const run = yield* startRun(executorId, scenario, world);
  yield* Effect.forEach(scenario.steps, (step) => perform(run, step), {
    discard: true,
  });
  yield* world.settle(run.rig.trace);
  return run.rig.trace.events;
});

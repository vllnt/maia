import type { Turn } from "@maiaos/protocol";
import { Deferred, Effect, type Scope } from "effect";

import { NEUTRAL_HOSTNAME } from "../../../../scripts/harness-fixture-scan.mjs";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { makeSessionRuntimeAdmission } from "../../../session/runtime/index.js";
import { fakeExecutorRuntimes } from "../../../testing/fake-executors.js";
import type {
  ExecutorRegistry,
  ExecutorRuntimeService,
  ExecutorSessionActivationInput,
} from "../../conversation/index.js";
import { makeNodeExecutorRegistry } from "../../registry/index.js";

import { makeRig, type Rig } from "./rig.js";
import { FIRST_SESSION, type Scenario, type Step } from "./scenarios.js";
import type { TraceEvent } from "./trace.js";

/** The fixture format, named in each file's header so a reader and a replay agree on it. */
export const FIXTURE_FORMAT = "maia.harness-replay/v1";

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

type Run = {
  readonly executorId: string;
  readonly registry: ExecutorRegistry;
  readonly rig: Rig;
  readonly runtime: ExecutorRuntimeService;
  readonly sessions: Map<string, Session>;
  readonly turnSessions: Map<string, Session>;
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
    onCompleted: ({ responseText, turnId }) =>
      ofTurn("completed", turnId, { text: responseText }),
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
  access: "read",
  activationAttemptId: `launching:${session.id}`,
  commandId: `command_${session.id}`,
  executor: { connectionId: "connection_replay", kind: run.executorId },
  nodePrivateRoot: "/private/maia",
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
  runtimeDirectory: "/private/run/maia/0000000000000000",
  sessionId: session.id,
  turns: turnOperations(run, session),
  workingDirectory: "/repositories/replay",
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

const waitFor = (run: Run, step: Of<"wait">) =>
  run.rig.trace.until(reached(step)).pipe(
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

const answerApproval = (run: Run, step: Of<"answer">) => {
  const pending = run.rig.answers.get(step.turn);
  if (pending === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        `Turn ${step.turn} asked no approval.`,
      ),
    );
  run.rig.trace.add({ do: "answer", text: step.text, turn: step.turn });
  return Effect.asVoid(
    Deferred.succeed(pending, { answer: step.text, decision: "answer" }),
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

/** A steer sends the new input, then interrupts the running turn: the fallback the replayed test executors take. */
const steerTurn = (run: Run, step: Of<"steer">) =>
  Effect.gen(function* () {
    const via = yield* run.registry.path(run.executorId, "steer");
    const { next, text, turn } = step;
    const session = run.turnSessions.get(turn)?.id ?? FIRST_SESSION;
    run.rig.trace.add({ do: "steer", session, text, turn, via });
    yield* sendTurn(run, { session, text, turn: next });
    yield* interruptTurn(run, turn);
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

const perform = (
  run: Run,
  step: Step,
): Effect.Effect<void, NodeRuntimeError> => {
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

/** The test Node's executor registry, with the rig's streams and approvals behind the test executor. */
const makeRegistry = (rig: Rig) =>
  Effect.gen(function* () {
    const registrations = yield* fakeExecutorRuntimes(undefined, rig.streams)(
      yield* makeSessionRuntimeAdmission(),
      { approvals: rig.approvals, sessionCredential: () => Effect.succeed({}) },
    );
    return yield* makeNodeExecutorRegistry(registrations);
  });

/** Every executor id the test Node registers. */
export const registeredExecutors = Effect.scoped(
  makeRegistry(makeRig()).pipe(
    Effect.map(({ registrations }) => registrations.map(({ id }) => id)),
  ),
);

/** A run of one scenario on one executor: the registry, its runtime and a rig that holds the header. */
const startRun = (executorId: string, scenario: Scenario) =>
  Effect.gen(function* () {
    const rig = makeRig();
    const registry = yield* makeRegistry(rig);
    const runtime = yield* registry.runtime(executorId);
    yield* requireCapabilities(registry, executorId, scenario);
    rig.trace.add({
      declares: declaredNames(registry, executorId),
      executor: executorId,
      format: FIXTURE_FORMAT,
      host: NEUTRAL_HOSTNAME,
      scenario: scenario.name,
    });
    const run: Run = {
      executorId,
      registry,
      rig,
      runtime,
      sessions: new Map(),
      turnSessions: new Map(),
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
): Effect.fn.Return<readonly TraceEvent[], NodeRuntimeError, Scope.Scope> {
  const run = yield* startRun(executorId, scenario);
  yield* Effect.forEach(scenario.steps, (step) => perform(run, step), {
    discard: true,
  });
  return run.rig.trace.events;
});

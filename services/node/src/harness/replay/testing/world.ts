import type { Turn } from "@maiaos/protocol";
import { Effect, type Scope } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type {
  ExecutorRegistry,
  ExecutorRuntimeService,
  ExecutorSessionActivationInput,
} from "../../conversation/index.js";

import type { Rig } from "./rig.js";
import type { Step } from "./scenarios.js";
import type { Trace, TraceEvent } from "./tape/index.js";

/** The fixture format, named in each file's header so a reader and a replay agree on it. */
export const FIXTURE_FORMAT = "maia.harness-replay/v1";

/** The Connection every driven Session names. */
export const REPLAY_CONNECTION = "connection_replay";

/** Fails a wait that never ends, so a broken adapter fails the test instead of hanging it. */
export const WAIT_LIMIT = "20 seconds";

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

export type Run = {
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

export type Of<TStep extends Step["do"]> = Extract<
  Step,
  { readonly do: TStep }
>;

type Send = {
  readonly session: string;
  readonly text: string;
  readonly turn: string;
};

export const note = (run: Run, event: TraceEvent) =>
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

export const activationFor = (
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

export const sessionOf = (run: Run, id: string): Session => {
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
export const sendTurn = (run: Run, input: Send) =>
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

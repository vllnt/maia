import {
  HOLD_ADMISSION_ERROR_CODE,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  type Session,
  type Workspace,
} from "@maiaos/protocol";
import { Duration, Effect, Schedule } from "effect";

import {
  failureDetailOf,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { RoutineDatabaseOperations } from "./database-operations.js";
import type { ClaimedFire } from "./fires.js";
import {
  type RoutineLaunch,
  RoutineLaunchFailure,
  type RoutineStop,
} from "./scheduler.js";

type Method =
  | "session.create"
  | "session.resume"
  | "session.show"
  | "session.start"
  | "session.stop"
  | "turn.send"
  | "workspace.list";
type RequestOf<TMethod extends Method> = Extract<
  LocalNodeRequestPayload,
  { readonly method: TMethod }
>;
type ResultOf<TMethod extends Method> = Extract<
  LocalNodeSuccessResult,
  { readonly method: TMethod }
>;

/**
 * A routine's scheduler acts as the Node's automation for that routine, never
 * as the operator: receipts name `routineActorId`, and its reach is the fire's
 * Project and, once the fire has one, its Session.
 */
export type RoutinePrincipal = {
  readonly projectId: string;
  readonly routineId: string;
  readonly sessionId?: string;
};

type SessionPrincipal = RoutinePrincipal & { readonly sessionId: string };

/**
 * Runs one of the launch requests in process as the routine's principal,
 * under the same holds and guards as a client request.
 */
export type RoutineExecute = (
  principal: RoutinePrincipal,
  request: RequestOf<Method>,
) => Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError>;

export type RoutineLauncherInput = {
  readonly attachSession: RoutineDatabaseOperations["attachRoutineFireSession"];
  readonly execute: RoutineExecute;
  readonly judgeFire: RoutineDatabaseOperations["judgeRoutineFire"];
  readonly pollMilliseconds?: number;
  readonly runningDeadlineMilliseconds?: number;
};

const WORKSPACE_PAGE = 100;
const DEFAULT_POLL_MILLISECONDS = 1000;
const DEFAULT_RUNNING_DEADLINE_MILLISECONDS = 120_000;
const SETTLED_STATES: ReadonlySet<Session["state"]> = new Set([
  "failed",
  "running",
  "stopped",
  "stopping",
]);

const reasonOf = (error: NodeRuntimeError) => {
  if (error.code === HOLD_ADMISSION_ERROR_CODE) return "held";
  return error.code === "saturated" ? "saturated" : "launch_failed";
};

/** Logs the refusal's code and the bounded message Maia wrote for it. */
const failed = (error: NodeRuntimeError) =>
  Effect.logWarning(
    "maia.node.routine_launch_failed",
    new Map<string, unknown>([
      ["code", error.code],
      ["message", failureDetailOf(error).message],
    ]),
  ).pipe(
    Effect.andThen(
      Effect.fail(new RoutineLaunchFailure({ reason: reasonOf(error) })),
    ),
  );

/** One request whose result must carry the method asked for; each run sends it afresh. */
const call = <TRequest extends RequestOf<Method>>(
  input: Pick<RoutineLauncherInput, "execute">,
  principal: RoutinePrincipal,
  request: TRequest,
): Effect.Effect<ResultOf<TRequest["method"]>, RoutineLaunchFailure> =>
  Effect.suspend(() => input.execute(principal, request)).pipe(
    Effect.catch(failed),
    Effect.flatMap((result) =>
      result.method === request.method
        ? Effect.succeed(result as ResultOf<TRequest["method"]>)
        : Effect.fail(new RoutineLaunchFailure({ reason: "launch_failed" })),
    ),
  );

/** Ready Workspaces, the Project's `local-main` first, then the rest by name. */
const orderedWorkspaces = (
  workspaces: readonly Workspace[],
): readonly Workspace[] =>
  workspaces
    .filter((workspace) => workspace.state === "ready")
    .toSorted(
      (left, right) =>
        Number(right.kind === "local-main") -
          Number(left.kind === "local-main") ||
        left.name.localeCompare(right.name),
    );

const chooseWorkspace = (
  input: RoutineLauncherInput,
  principal: RoutinePrincipal,
  fire: ClaimedFire,
) =>
  call(input, principal, {
    method: "workspace.list",
    parameters: {
      afterCursor: "0",
      limit: WORKSPACE_PAGE,
      projectId: fire.template.projectId,
    },
  }).pipe(
    Effect.flatMap(({ items }) => {
      const [chosen] = orderedWorkspaces(items);
      return chosen === undefined
        ? Effect.fail(
            new RoutineLaunchFailure({ reason: "workspace_unavailable" }),
          )
        : Effect.succeed(chosen.id);
    }),
  );

const createRequest = (
  fire: ClaimedFire,
  workspaceId: string,
): RequestOf<"session.create"> => {
  const { agentId, connectionId, executor, model } = fire.template;
  return {
    method: "session.create",
    parameters: {
      commandId: `${fire.fireId}.create`,
      expectedRevision: "0",
      workspaceId,
      ...(agentId === undefined ? {} : { agentId }),
      ...(connectionId === undefined ? {} : { connectionId }),
      ...(executor === undefined ? {} : { executor }),
      ...(model === undefined ? {} : { model }),
    },
  };
};

const showSession = (
  input: RoutineLauncherInput,
  principal: SessionPrincipal,
) =>
  call(input, principal, {
    method: "session.show",
    parameters: { sessionId: principal.sessionId },
  }).pipe(Effect.map(({ session }) => session));

/** Polls `session.show` until the Session runs or stops, or the deadline passes. */
const awaitRunning = (
  input: RoutineLauncherInput,
  principal: SessionPrincipal,
) =>
  showSession(input, principal).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(
        Duration.millis(input.pollMilliseconds ?? DEFAULT_POLL_MILLISECONDS),
      ),
      until: (session) => SETTLED_STATES.has(session.state),
    }),
    Effect.timeoutOrElse({
      duration: Duration.millis(
        input.runningDeadlineMilliseconds ??
          DEFAULT_RUNNING_DEADLINE_MILLISECONDS,
      ),
      orElse: () =>
        Effect.fail(new RoutineLaunchFailure({ reason: "launch_failed" })),
    }),
    Effect.filterOrFail(
      (session) => session.state === "running",
      () => new RoutineLaunchFailure({ reason: "launch_failed" }),
    ),
  );

/**
 * Stops a finished fire's Session at the revision the eligibility query read,
 * so a turn a person sends after that read changes the revision and the Node
 * refuses the stop. The Session then gives its runtime slot back and keeps its
 * history and diff. The request logs a refusal; the next tick finds the
 * Session again and decides afresh.
 */
export const makeRoutineStopper =
  (input: Pick<RoutineLauncherInput, "execute">): RoutineStop =>
  ({ fireId, projectId, revision, routineId, sessionId }) =>
    call(
      input,
      { projectId, routineId, sessionId },
      {
        method: "session.stop",
        parameters: {
          commandId: `${fireId}.stop.${revision}`,
          expectedRevision: revision,
          sessionId,
        },
      },
    ).pipe(Effect.ignore);

/** Chooses the Workspace and creates the fire's Session, acting as the routine of its Project. */
const createSession = (input: RoutineLauncherInput, fire: ClaimedFire) => {
  const scope = {
    projectId: fire.template.projectId,
    routineId: fire.routineId,
  };
  return chooseWorkspace(input, scope, fire).pipe(
    Effect.flatMap((workspaceId) =>
      call(input, scope, createRequest(fire, workspaceId)),
    ),
    Effect.map(({ session }) => ({
      principal: { ...scope, sessionId: session.id },
      session,
    })),
  );
};

/** The fire a step belongs to and the Session revision it expects. */
type Step = { readonly fire: ClaimedFire; readonly revision: string };

/** Each step names a command ID of the fire, so a repeat replays the receipt. */
const startSession = (
  input: RoutineLauncherInput,
  principal: SessionPrincipal,
  { fire, revision }: Step,
) =>
  call(input, principal, {
    method: "session.start",
    parameters: {
      commandId: `${fire.fireId}.start`,
      expectedRevision: revision,
      sessionId: principal.sessionId,
    },
  });

const sendPrompt = (
  input: RoutineLauncherInput,
  principal: SessionPrincipal,
  { fire, revision }: Step,
) =>
  call(input, principal, {
    method: "turn.send",
    parameters: {
      commandId: `${fire.fireId}.send`,
      expectedRevision: revision,
      input: { text: fire.template.prompt, type: "text" },
      sessionId: principal.sessionId,
    },
  }).pipe(Effect.map(({ turn }) => turn.id));

/**
 * Judges a continue fire again, as its claim did, and returns the home Session
 * it may still send to. A launch retries and waits, so the Agent or its home
 * Session can change after the claim.
 */
const judgedHomeSession = (input: RoutineLauncherInput, fire: ClaimedFire) =>
  input.judgeFire(fire).pipe(
    Effect.catch(failed),
    Effect.flatMap(({ blocker, homeSessionId }) =>
      blocker === undefined && homeSessionId !== undefined
        ? Effect.succeed(homeSessionId)
        : Effect.fail(
            new RoutineLaunchFailure({
              reason: blocker ?? "home_session_unavailable",
            }),
          ),
    ),
  );

/**
 * A home Session takes the turn when it runs, and runs again after a resume
 * when it stopped. In any other state a person or the runtime holds it, and the
 * routine neither waits it out nor takes it over.
 */
const runningHomeSession = (
  input: RoutineLauncherInput,
  principal: SessionPrincipal,
  { fire, session }: { readonly fire: ClaimedFire; readonly session: Session },
): Effect.Effect<Session, RoutineLaunchFailure> => {
  if (session.state === "running") return Effect.succeed(session);
  if (session.state === "stopped")
    return call(input, principal, {
      method: "session.resume",
      parameters: {
        commandId: `${fire.fireId}.resume`,
        expectedRevision: session.revision,
        sessionId: principal.sessionId,
      },
    }).pipe(Effect.andThen(awaitRunning(input, principal)));
  return Effect.fail(
    new RoutineLaunchFailure({ reason: "home_session_unavailable" }),
  );
};

/**
 * Sends the template's prompt to the Agent's home Session as the fire's turn.
 * The routine neither creates nor stops that Session: it outlives every fire.
 * It judges the fire before it touches the Session and again before the send,
 * after any wait for a resume.
 */
const continueSession = (input: RoutineLauncherInput, fire: ClaimedFire) =>
  Effect.gen(function* () {
    const homeSessionId = yield* judgedHomeSession(input, fire);
    const principal = {
      projectId: fire.template.projectId,
      routineId: fire.routineId,
      sessionId: homeSessionId,
    };
    yield* input
      .attachSession({ fireId: fire.fireId, sessionId: homeSessionId })
      .pipe(Effect.catch(failed));
    const running = yield* showSession(input, principal).pipe(
      Effect.flatMap((session) =>
        runningHomeSession(input, principal, { fire, session }),
      ),
    );
    yield* judgedHomeSession(input, fire);
    const turnId = yield* sendPrompt(input, principal, {
      fire,
      revision: running.revision,
    });
    return { sessionId: homeSessionId, turnId };
  });

/** Creates and starts the fire's Session, then sends the template's prompt as its first turn. */
const startNewSession = (input: RoutineLauncherInput, fire: ClaimedFire) =>
  Effect.gen(function* () {
    const { principal, session } = yield* createSession(input, fire);
    yield* input
      .attachSession({ fireId: fire.fireId, sessionId: session.id })
      .pipe(Effect.catch(failed));
    yield* startSession(input, principal, {
      fire,
      revision: session.revision,
    });
    const running = yield* awaitRunning(input, principal);
    const turnId = yield* sendPrompt(input, principal, {
      fire,
      revision: running.revision,
    });
    return { sessionId: session.id, turnId };
  });

/**
 * Runs one claimed fire: a new Session by default, or the Agent's home Session
 * for a routine that continues. Each request carries a command ID the fire
 * names, so a repeat of a step the Node already committed replays its receipt
 * instead of doing the work twice.
 */
export const makeRoutineLauncher =
  (input: RoutineLauncherInput): RoutineLaunch =>
  (fire) =>
    fire.template.mode === "continue"
      ? continueSession(input, fire)
      : startNewSession(input, fire);

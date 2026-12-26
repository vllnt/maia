import type {
  LocalNodeRequestPayload,
  Session,
  TurnSendResult,
  TurnSteerPreviewResult,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import { canonicalJson, hash } from "../../../../../canonical-json/index.js";
import type { ExecutorRuntimeService } from "../../../../../harness/conversation/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../../runtime/errors/index.js";
import {
  checkTurnLine,
  type InterruptRequest,
  LOCAL_USER_ACTOR_ID,
  type SendRequest,
  type SteerPreviewRequest,
  type TurnRequestServices,
} from "../runtime/index.js";

type SteerConfirmation = Extract<
  LocalNodeRequestPayload,
  { readonly method: "turn.steer.confirm" }
>["parameters"];

/** What a steer preview names: the turn, the new input and the Session revision. */
export type SteerBinding = Omit<
  SteerConfirmation,
  "inputDigest" | "proof" | "validUntil"
>;

/** A preview stays valid this long; a person confirms within it. */
export const STEER_PREVIEW_TTL_MS = 30_000;

/**
 * What a preview binds: the operation, the actor, the command, the turn, the
 * new input, the Session revision and the path the executor takes, so a
 * confirmation holds for the steer the person read and no other.
 */
export const steerDigest = (
  actorId: string,
  bound: SteerBinding,
  path: string,
): string =>
  hash(
    canonicalJson({
      actorId,
      commandId: bound.commandId,
      expectedRevision: bound.expectedRevision,
      input: bound.input,
      method: "turn.steer.confirm",
      path,
      turnId: bound.turnId,
    }),
  );

/** What a proof seals: the digest and the instant the preview expires. */
export const steerProofBinding = (digest: string, validUntil: string): string =>
  `${digest}\n${validUntil}`;

export const steerConflict = (message: string, retryable: boolean) =>
  Effect.fail(makeNodeRuntimeError("storage_conflict", message, retryable));

/**
 * How the Session's executor takes a steer, and the effect that reads its
 * runtime; fails naming the executor and the capability it lacks.
 */
export const steerExecutor = Effect.fn("Turn.steerExecutor")(function* (
  services: TurnRequestServices,
  { executor }: Session,
) {
  if (executor === undefined || services.executors === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This node steers a Session that has an executor.",
      ),
    );
  return {
    path: yield* services.executors.path(executor.kind, "steer"),
    runtime: services.executors.runtime(executor.kind),
  };
});

/** The turn a steer names, its Session, the path the Session's executor takes and that executor's runtime. */
export const steerTarget = Effect.fn("Turn.steerTarget")(function* (
  services: TurnRequestServices,
  turnId: string,
) {
  const { turn } = yield* services.database.showTurn(turnId);
  const { session } = yield* services.database.showSession(turn.sessionId);
  const { path, runtime } = yield* steerExecutor(services, session);
  return { path, runtime, session, turn };
});

export type SteerTarget = Effect.Success<ReturnType<typeof steerTarget>>;

export const requireRunning = (turn: TurnSendResult["turn"]) =>
  turn.state === "running"
    ? Effect.void
    : steerConflict(
        `The turn is ${turn.state}, not running: send a turn to the Session instead of steering.`,
        false,
      );

/** A steer binds the Session revision its person read, so a Session that moved on needs a new look. */
export const requireSteerRevision = (
  { revision }: Session,
  { expectedRevision }: Pick<SteerBinding, "expectedRevision">,
) =>
  revision === expectedRevision
    ? Effect.void
    : steerConflict(
        `The Session is at revision ${revision}, not ${expectedRevision}: read it again before steering.`,
        true,
      );

/** A steer binds the Session revision its person read, and its input carries no command (D-327). */
export const requireSteerable = Effect.fn("Turn.requireSteerable")(function* (
  services: TurnRequestServices,
  session: Session,
  parameters: Pick<SteerBinding, "expectedRevision" | "input">,
) {
  yield* requireSteerRevision(session, parameters);
  yield* checkTurnLine(
    services,
    parameters.input.text,
    Effect.succeed(session),
  );
});

/** The new input as the next turn, under the steer's own command ID. */
export const steerSend = (
  bound: SteerBinding,
  sessionId: string,
): SendRequest => ({
  method: "turn.send",
  parameters: {
    commandId: bound.commandId,
    expectedRevision: bound.expectedRevision,
    input: bound.input,
    sessionId,
  },
});

/** The Node's own interrupt of a running turn, under an ID derived from the command that asked for it. */
export const derivedInterrupt = (
  commandId: string,
  sessionRevision: string,
  turnId: string,
): InterruptRequest => ({
  method: "turn.interrupt",
  parameters: {
    commandId: `${commandId}.interrupt`,
    expectedRevision: sessionRevision,
    turnId,
  },
});

export const steerInterrupt = (
  bound: SteerBinding,
  sessionRevision: string,
): InterruptRequest =>
  derivedInterrupt(bound.commandId, sessionRevision, bound.turnId);

/**
 * What a steer will do and the path it takes. A turn that is not running, a
 * stale Session revision or an executor that lacks a capability refuses it.
 * The Node sends, interrupts and stores nothing: the proof seals the digest
 * and the expiry, and the Node keeps no preview.
 */
export const steerPreviewRequest = Effect.fn("Turn.steerPreview")(function* (
  services: TurnRequestServices,
  request: SteerPreviewRequest,
): Effect.fn.Return<TurnSteerPreviewResult, NodeRuntimeError> {
  const { parameters } = request;
  const { path, session, turn } = yield* steerTarget(
    services,
    parameters.turnId,
  );
  yield* requireRunning(turn);
  yield* requireSteerable(services, session, parameters);
  const validUntil = new Date(
    (yield* Clock.currentTimeMillis) + STEER_PREVIEW_TTL_MS,
  ).toISOString();
  const inputDigest = steerDigest(LOCAL_USER_ACTOR_ID, parameters, path);
  return {
    ...parameters,
    inputDigest,
    method: "turn.steer.preview",
    path,
    proof: services.database.previewProofs.seal(
      steerProofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
});

/**
 * The runtime's ID for the turn while its executor holds the turn live. The
 * ledger says a turn runs; the executor knows whether it can still take input.
 * A turn the executor no longer holds, such as one a restart left behind,
 * takes no steer.
 */
export const liveRuntimeTurnId = Effect.fn("Turn.liveRuntimeTurnId")(function* (
  runtime: Pick<ExecutorRuntimeService, "observeSessions">,
  turn: TurnSendResult["turn"],
) {
  const observed = (yield* runtime.observeSessions).find(
    ({ sessionId }) => sessionId === turn.sessionId,
  );
  if (observed?.turn?.turnId !== turn.id)
    return yield* steerConflict(
      "The turn is not live in its executor: send a turn to the Session instead of steering.",
      false,
    );
  return observed.turn.runtimeTurnId;
});

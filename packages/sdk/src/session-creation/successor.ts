import type {
  ReceiptGetResult,
  Session,
  SessionStartParameters,
  SessionStartResult,
  TurnSendParameters,
  TurnSendResult,
} from "@maiaos/protocol";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/** How long a successor may take to run before a retry has to start it again. */
export const SUCCESSOR_RUNNING_DEADLINE_MILLISECONDS = 120_000;

export type Receipt = ReceiptGetResult["receipt"];

/**
 * What `session.fork.confirm` and `session.switch.confirm` return that a
 * handoff needs: whether this confirmation created the new Session or
 * replayed an earlier one, the Session, and, for a fork that reruns a turn,
 * the text of its first turn.
 */
export type Successor = {
  readonly delivery: "duplicate" | "new";
  readonly handoff?: string;
  readonly session: Session;
};

/** The requests a handoff composes, as Effect values failing with `TError`. */
export type SuccessorClient<TError> = {
  /** The Session once it runs or stops; at the deadline, the last state seen. */
  readonly awaitRunning: (sessionId: string) => Effect.Effect<Session, TError>;
  /** The receipt of a command, or `undefined` when the Node holds none. */
  readonly findReceipt: (
    commandId: string,
  ) => Effect.Effect<Receipt | undefined, TError>;
  readonly sendTurn: (
    parameters: TurnSendParameters,
  ) => Effect.Effect<TurnSendResult, TError>;
  readonly startSession: (
    parameters: SessionStartParameters,
  ) => Effect.Effect<SessionStartResult, TError>;
};

/** The successor started but does not run; a retry under the same command ID starts it again and sends any handoff. */
export class SuccessorNotRunning extends Data.TaggedError(
  "SuccessorNotRunning",
)<{
  readonly commandId: string;
  readonly message: string;
  readonly session: Session;
}> {}

const notRunning = (commandId: string, session: Session) =>
  new SuccessorNotRunning({
    commandId,
    message: `The new Session ${session.id} is ${session.state}, not running: once it runs (resume it if it failed or stopped), retry with command ID ${commandId}.`,
    session,
  });

/** A successor that runs and, for a rerun, the turn that carries its handoff. */
export type HandedOff = {
  readonly session: Session;
  readonly turnId?: string;
};

/**
 * Starts the Session a confirmed fork or switch created and waits until it
 * runs. A fork that reruns a turn then sends the handoff as its first turn;
 * any other successor stays idle until its first message, which the Node
 * puts after the source's turns. The confirmation's command ID derives both
 * steps' IDs (`<id>.start`, `<id>.send`), so a retry replays the start and,
 * when the confirmation replayed an earlier one, finds a sent handoff by its
 * receipt instead of sending it twice. The CLI and every app run this one
 * flow after the confirmation.
 */
export const handOffToSuccessor = <TError>(
  client: SuccessorClient<TError>,
  commandId: string,
  { delivery, handoff, session }: Successor,
): Effect.Effect<HandedOff, SuccessorNotRunning | TError> =>
  Effect.gen(function* () {
    yield* client.startSession({
      commandId: `${commandId}.start`,
      expectedRevision: session.revision,
      sessionId: session.id,
    });
    const running = yield* client.awaitRunning(session.id);
    if (running.state !== "running")
      return yield* Effect.fail(notRunning(commandId, running));
    if (handoff === undefined) return { session: running };
    const send = `${commandId}.send`;
    const sent =
      delivery === "new" ? undefined : yield* client.findReceipt(send);
    if (sent !== undefined) return { session: running, turnId: sent.target.id };
    const turn = yield* client.sendTurn({
      commandId: send,
      expectedRevision: running.revision,
      input: { text: handoff, type: "text" },
      sessionId: session.id,
    });
    return { session: running, turnId: turn.turn.id };
  });

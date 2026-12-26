import { nextCompactId } from "@maiaos/client-core/id-generator";
import {
  createSessions,
  type LocalNodeClient,
  MaiaClientError,
  type NewIdentifier,
  planSessionCreation,
  type SessionCreationClient,
  type SessionCreationOperation,
  type SessionCreationOutcome,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  Connection,
  failureText,
  FAULT_MESSAGES,
  faultOf,
} from "../connection";

import {
  type Attempt,
  failureOf,
  type NextRun,
  planFailure,
  type StartedSession,
  type StartFailure,
  stoppedRun,
} from "./form";

/** How a run ended: the Session runs with its first turn, or a step stopped it and the attempt stays for a retry. */
export type RunEnd =
  | {
      readonly attempt?: Attempt;
      readonly failure: StartFailure;
      readonly status: "failed";
    }
  | { readonly session: StartedSession; readonly status: "started" };

/** The last refusal of each step, as the Node sent it: the SDK's outcome keeps its kind and drops its words. */
type Refusals = Map<SessionCreationOperation, unknown>;

/** Follows one request: a refusal stays under its operation, an answer forgets the one before. */
const noted = <TResult>(
  refusals: Refusals,
  operation: SessionCreationOperation,
  answer: Promise<TResult>,
): Promise<TResult> => {
  void answer.then(
    () => refusals.delete(operation),
    (error: unknown) => refusals.set(operation, error),
  );
  return answer;
};

/** The operations the SDK's flow composes, on the page's client, with each step's refusal kept. */
const observed = (
  client: LocalNodeClient,
  refusals: Refusals,
): SessionCreationClient => ({
  createSession: (parameters, options) =>
    noted(
      refusals,
      "session.create",
      client.createSession(parameters, options),
    ),
  getReceipt: (parameters, options) => client.getReceipt(parameters, options),
  listWorkspaces: (parameters, options) =>
    client.listWorkspaces(parameters, options),
  sendTurn: (parameters, options) =>
    noted(refusals, "turn.send", client.sendTurn(parameters, options)),
  showSession: (parameters, options) =>
    noted(refusals, "session.show", client.showSession(parameters, options)),
  startSession: (parameters, options) =>
    noted(refusals, "session.start", client.startSession(parameters, options)),
});

/**
 * The SDK's flow mints command and request IDs through a synchronous call.
 * This one draws each from the page's `IdGenerator`, like every other request
 * of the app, so a test that provides one sees the same IDs.
 */
const newIdentifier: Effect.Effect<NewIdentifier> = Effect.map(
  Effect.context(),
  (context) => (prefix) => Effect.runSyncWith(context)(nextCompactId(prefix)),
);

/** Why the plan was not made: the SDK's own sentence for an input it refuses, else the Node's words for the read. */
const planText = (error: unknown): string => {
  if (!(error instanceof MaiaClientError))
    return FAULT_MESSAGES[faultOf(error)];
  if (error.remoteError !== undefined) return error.remoteError.message;
  return error.code === "invalid_request"
    ? error.message
    : FAULT_MESSAGES[faultOf(error)];
};

type Run = {
  readonly client: LocalNodeClient;
  readonly newId: NewIdentifier;
};

/** The plan of an input: `workspace.list` names the Project's Workspace and the SDK mints the three command IDs once. */
const planOf = ({ client, newId }: Run, { input }: NextRun) =>
  Effect.tryPromise({
    catch: (error): StartFailure => planFailure(planText(error)),
    try: (signal) =>
      planSessionCreation(observed(client, new Map()), input, {
        newId,
        signal,
      }),
  });

/** One run of a plan through the SDK's flow, with the steps' refusals. A previous outcome replays its requests. */
const runPlan = (
  { client, newId }: Run,
  { outcome: previous, plan }: Pick<Attempt, "outcome" | "plan">,
  onProgress: (outcome: SessionCreationOutcome) => void,
) => {
  const refusals: Refusals = new Map();
  return Effect.tryPromise({
    catch: (error): string => failureText(error),
    try: (signal) =>
      createSessions(observed(client, refusals), plan, {
        newId,
        onProgress: ([outcome]) => {
          if (outcome !== undefined) onProgress(outcome);
        },
        ...(previous === undefined ? {} : { previous: [previous] }),
        signal,
      }),
  }).pipe(Effect.map(([outcome]) => ({ outcome, refusals })));
};

/** The Node's words for the step an outcome stopped at, when the Node refused that request. */
const nodeText = (
  outcome: SessionCreationOutcome,
  refusals: Refusals,
): string | undefined => {
  const refusal =
    outcome.error === undefined
      ? undefined
      : refusals.get(outcome.error.operationId);
  return refusal === undefined ? undefined : failureText(refusal);
};

/** How a run of `attempt` ended, from the one outcome of its one Session. */
const endOf = (
  attempt: Attempt,
  outcome: SessionCreationOutcome | undefined,
  refusals: Refusals,
): RunEnd => {
  if (outcome === undefined)
    return { attempt, failure: stoppedRun(), status: "failed" };
  const { projectId } = attempt.input;
  return outcome.stage === "sent" && outcome.sessionId !== undefined
    ? {
        session: { projectId, sessionId: outcome.sessionId },
        status: "started",
      }
    : {
        attempt: { ...attempt, outcome },
        failure: failureOf(attempt.input, outcome, nodeText(outcome, refusals)),
        status: "failed",
      };
};

/**
 * Starts a Session with its first message through the SDK's session-creation
 * flow: `planSessionCreation` reads the Project's Workspace, then
 * `createSessions` sends `session.create` and `session.start`, waits until
 * the Session runs and sends the message as `turn.send`. `onProgress` gets
 * each outcome the flow publishes. A run that picks an attempt up keeps its
 * plan and passes its outcome on, so the Node answers the same commands and
 * makes no second Session or turn. Every failure is an end the dialog shows;
 * interruption alone fails the program.
 */
export const startSession = (
  next: NextRun,
  onProgress: (outcome: SessionCreationOutcome) => void,
): Effect.Effect<RunEnd, never, Connection> =>
  Effect.gen(function* () {
    const { client, forgetReads } = yield* Connection;
    const run: Run = { client, newId: yield* newIdentifier };
    const { input, resume } = next;
    const plan = resume?.plan ?? (yield* planOf(run, next));
    const attempt: Attempt = { ...resume, input, plan };
    return yield* runPlan(run, attempt, onProgress).pipe(
      Effect.map(({ outcome, refusals }) => endOf(attempt, outcome, refusals)),
      Effect.catch((error) =>
        Effect.succeed<RunEnd>({
          attempt,
          failure: stoppedRun(error),
          status: "failed",
        }),
      ),
      // A run that got anywhere made Sessions or turns the page read before.
      Effect.tap(() => forgetReads),
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed<RunEnd>({ failure: error, status: "failed" }),
    ),
  );

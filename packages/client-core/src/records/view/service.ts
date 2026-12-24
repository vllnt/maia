import {
  type AgentsListParameters,
  type AgentsListResult,
  type AgentsShowResult,
  classifyClientError,
  type InteractionListParameters,
  type InteractionListResult,
  type InteractionShowResult,
  type LocalNodeClient,
  type RoutineListParameters,
  type RoutineListResult,
  type RoutineShowResult,
} from "@maiaos/sdk";
import { Context, Effect, Layer, Option } from "effect";

import { nextCompactId } from "../../id-generator/index.js";
import { PresentationError } from "../../presentation/index.js";

/** The bounded reads of agents, routines and interactions, and the Node instance. */
export type RecordsService = {
  /** The answering Node process instance, from `node.status`. */
  readonly instance: Effect.Effect<string, PresentationError>;
  readonly listAgents: (
    input: AgentsListParameters,
  ) => Effect.Effect<AgentsListResult, PresentationError>;
  readonly listInteractions: (
    input: InteractionListParameters,
  ) => Effect.Effect<InteractionListResult, PresentationError>;
  readonly listRoutines: (
    input: RoutineListParameters,
  ) => Effect.Effect<RoutineListResult, PresentationError>;
  /** `None` when the Node holds no such agent. */
  readonly showAgent: (
    agentId: string,
  ) => Effect.Effect<Option.Option<AgentsShowResult>, PresentationError>;
  /** `None` when the Node holds no such interaction. */
  readonly showInteraction: (
    interactionId: string,
  ) => Effect.Effect<Option.Option<InteractionShowResult>, PresentationError>;
  /** `None` when the Node holds no such routine. */
  readonly showRoutine: (
    routineId: string,
  ) => Effect.Effect<Option.Option<RoutineShowResult>, PresentationError>;
};

/** The service the records views read through. */
export class RecordsApi extends Context.Service<RecordsApi, RecordsService>()(
  "@maiaos/client-core/RecordsApi",
) {}

/** The SDK operations the records views use. */
export type RecordsClient = Pick<
  LocalNodeClient,
  | "listAgents"
  | "listInteractions"
  | "listRoutines"
  | "showAgent"
  | "showInteraction"
  | "showRoutine"
>;

type Dependencies = {
  readonly client: RecordsClient;
  readonly instance: RecordsService["instance"];
};

/** What an SDK read needs of its caller: the request identifier and the cancellation signal. */
export type ReadOptions = {
  readonly messageId: string;
  readonly signal: AbortSignal;
};

/**
 * The SDK's classification in the views' words: a Node without the operation
 * is `unavailable`, a refusal by the credential, role or platform bridge is
 * `denied`, and a record the Node does not hold is `scope_mismatch`.
 */
const reasonOf = (error: unknown): PresentationError => {
  if (error instanceof PresentationError) return error;
  const { kind } = classifyClientError(error, { mutation: false });
  if (kind === "unavailable" || kind === "denied" || kind === "invalid")
    return new PresentationError(kind);
  return new PresentationError(
    kind === "conflict" || kind === "not_found" ? "scope_mismatch" : "offline",
  );
};

const isAbsent = (error: unknown): boolean =>
  classifyClientError(error, { mutation: false }).kind === "not_found";

/**
 * How long a read waits: past the longest deadline a shell gives a request
 * (`shellBridgePolicy.maximumDeadlineMs`, 30 s). The SDK and the shell cut a
 * read at its operation's own deadline and name the failure, so this is a
 * backstop; a shorter wait would cut a slow history read first.
 */
const READ_ANSWER_DEADLINE = "30500 millis";

/**
 * One SDK read as an Effect: a fresh request identifier, the wait of
 * `READ_ANSWER_DEADLINE` that fails as `offline`, and the failure the
 * request raised. Interrupting the Effect aborts the request's signal.
 */
export const attemptRead = <TResult>(
  request: (options: ReadOptions) => Promise<TResult>,
): Effect.Effect<TResult, unknown> =>
  Effect.flatMap(nextCompactId("records"), (messageId) =>
    Effect.tryPromise({
      catch: (error) => error,
      try: (signal) => request({ messageId, signal }),
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: READ_ANSWER_DEADLINE,
      orElse: () => Effect.fail(new PresentationError("offline")),
    }),
  );

const read = <TResult>(request: (options: ReadOptions) => Promise<TResult>) =>
  attemptRead(request).pipe(Effect.mapError(reasonOf));

const readOrAbsent = <TResult>(
  request: (options: ReadOptions) => Promise<TResult>,
) =>
  attemptRead(request).pipe(
    Effect.map(Option.some),
    Effect.catchIf(isAbsent, () => Effect.succeed(Option.none<TResult>())),
    Effect.mapError(reasonOf),
  );

/** The records reads over an SDK client; the platform supplies the Node instance. */
export const makeRecordsLayer = ({ client, instance }: Dependencies) =>
  Layer.succeed(RecordsApi, {
    instance,
    listAgents: (input) =>
      read((options) => client.listAgents({ ...input }, options)),
    listInteractions: (input) =>
      read((options) => client.listInteractions({ ...input }, options)),
    listRoutines: (input) =>
      read((options) => client.listRoutines({ ...input }, options)),
    showAgent: (agentId) =>
      readOrAbsent((options) => client.showAgent({ agentId }, options)),
    showInteraction: (interactionId) =>
      readOrAbsent((options) =>
        client.showInteraction({ interactionId }, options),
      ),
    showRoutine: (routineId) =>
      readOrAbsent((options) => client.showRoutine({ routineId }, options)),
  });

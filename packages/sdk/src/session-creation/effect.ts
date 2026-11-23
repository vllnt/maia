import type {
  FailureDetail,
  Session,
  SessionCreateParameters,
  SessionStartParameters,
  TurnSendParameters,
  Workspace,
} from "@maiaos/protocol";
import * as Crypto from "effect/Crypto";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

import type { EffectClient } from "../request/effect.js";
import { classifyClientError, MaiaClientError } from "../request/index.js";

import {
  orderExecutionWorkspaces,
  type SessionCreationClient,
  type SessionCreationInput,
  type SessionCreationItem,
  type SessionCreationOperation,
  type SessionCreationOutcome,
  type SessionCreationPlan,
  sessionCreationSettled,
  splitTasks,
} from "./tasks.js";

/** The operations a batch composes, as Effect values failing with `TError`. */
export type SessionCreationEffectClient<TError = MaiaClientError> =
  EffectClient<SessionCreationClient, TError>;

/** Fresh command and request IDs as Effect values. */
export type NextIdentifier = (
  prefix: "command" | "request",
) => Effect.Effect<string>;

const ITEM_CONCURRENCY = 4;
const RUNNING_DEADLINE_MILLISECONDS = 120_000;
const WORKSPACE_PAGE = 100;

type PromiseOperation = (
  parameters: unknown,
  options: { readonly messageId: string; readonly signal: AbortSignal },
) => Promise<unknown>;

/** A Promise client's operations as Effect values; interruption aborts the request. */
export const fromPromiseClient = <
  TClient extends Partial<SessionCreationClient>,
>(
  client: TClient,
): EffectClient<TClient, unknown> =>
  // The mapped entries keep every operation name and parameter list.
  Object.fromEntries(
    Object.entries<PromiseOperation>(
      client as Record<string, PromiseOperation>,
    ).map(([name, operation]) => [
      name,
      (parameters: unknown, options: { readonly messageId: string }) =>
        Effect.tryPromise({
          catch: (error) => error,
          try: (signal) => operation(parameters, { ...options, signal }),
        }),
    ]),
  ) as EffectClient<TClient, unknown>;

const invalid = (message: string) =>
  new MaiaClientError("invalid_request", message);

const pickWorkspace = (
  workspaces: readonly Workspace[],
  workspaceId: string | undefined,
): Effect.Effect<string, MaiaClientError> => {
  const ready = orderExecutionWorkspaces(workspaces);
  const chosen =
    workspaceId === undefined
      ? ready[0]
      : ready.find((workspace) => workspace.id === workspaceId);
  return chosen === undefined
    ? Effect.fail(
        invalid("The Project has no ready execution Workspace by that ID."),
      )
    : Effect.succeed(chosen.id);
};

const chooseWorkspace = <TError>(
  client: SessionCreationEffectClient<TError>,
  input: SessionCreationInput,
  nextId: NextIdentifier,
): Effect.Effect<string, MaiaClientError | TError> => {
  const { projectId, workspaceId } = input;
  if (projectId === undefined)
    return workspaceId === undefined
      ? Effect.fail(invalid("Name a Project or a Workspace."))
      : Effect.succeed(workspaceId);
  return nextId("request").pipe(
    Effect.flatMap((messageId) =>
      client.listWorkspaces(
        { afterCursor: "0", limit: WORKSPACE_PAGE, projectId },
        { messageId },
      ),
    ),
    Effect.flatMap((page) => pickWorkspace(page.items, workspaceId)),
  );
};

const mintCommands = (nextId: NextIdentifier) =>
  Effect.all({
    create: nextId("command"),
    send: nextId("command"),
    start: nextId("command"),
  });

/** Splits the input, chooses the Workspace and mints each command ID once. */
export const planSessionCreationWith = <TError>(
  client: SessionCreationEffectClient<TError>,
  input: SessionCreationInput,
  nextId: NextIdentifier,
): Effect.Effect<SessionCreationPlan, MaiaClientError | TError> =>
  Effect.gen(function* () {
    const { accepted, refusals } = splitTasks(input);
    if (accepted.length === 0)
      return yield* Effect.fail(invalid("Add at least one task line."));
    const workspaceId = yield* chooseWorkspace(client, input, nextId);
    const items = yield* Effect.forEach(
      accepted,
      (entry, index): Effect.Effect<SessionCreationItem> =>
        Effect.map(mintCommands(nextId), (commands) => ({
          commands,
          index,
          ...entry,
        })),
    );
    return { items, refusals, session: input.session, workspaceId };
  });

const STOPPED_STATES: ReadonlySet<Session["state"]> = new Set([
  "failed",
  "stopped",
  "stopping",
]);
const SETTLED_STATES: ReadonlySet<Session["state"]> = new Set([
  ...STOPPED_STATES,
  "running",
]);

const backoff = Schedule.min([
  Schedule.exponential("250 millis"),
  Schedule.spaced("2 seconds"),
]);

const neverSeen = () =>
  new MaiaClientError(
    "deadline_exceeded",
    "The Session did not answer before the deadline.",
  );

/** One `session.show`, retried with backoff while the Node does not answer. */
const showWhileOffline = <TError>(
  client: Pick<SessionCreationEffectClient<TError>, "showSession">,
  sessionId: string,
  nextId: NextIdentifier,
) =>
  nextId("request").pipe(
    Effect.flatMap((messageId) =>
      client.showSession({ sessionId }, { messageId }),
    ),
    Effect.map((result) => result.session),
    Effect.retry({
      schedule: backoff,
      while: (error) =>
        classifyClientError(error, { mutation: false }).kind === "offline",
    }),
  );

/**
 * Polls `session.show` with backoff until the Session runs or stops. At the
 * deadline it returns the last state seen, so the caller reads `state`
 * instead of guessing.
 */
export const awaitSessionRunningWith = <TError>(
  client: Pick<SessionCreationEffectClient<TError>, "showSession">,
  sessionId: string,
  options: {
    readonly deadlineMilliseconds: number;
    readonly nextId: NextIdentifier;
  },
): Effect.Effect<Session, MaiaClientError | TError> =>
  Effect.flatMap(Ref.make(Option.none<Session>()), (last) =>
    showWhileOffline(client, sessionId, options.nextId).pipe(
      Effect.tap((session) => Ref.set(last, Option.some(session))),
      Effect.repeat({
        schedule: backoff,
        until: (session) => SETTLED_STATES.has(session.state),
      }),
      Effect.timeoutOrElse({
        duration: options.deadlineMilliseconds,
        orElse: () =>
          Effect.flatMap(Ref.get(last), (seen) =>
            Option.match(seen, {
              onNone: () => Effect.fail(neverSeen()),
              onSome: (session) => Effect.succeed(session),
            }),
          ),
      }),
    ),
  );

type Outcome = SessionCreationOutcome;

/** A step's failure, kept with its operation; `state` marks a Session that never ran. */
class StepFailure extends Data.TaggedError("SessionCreationStepFailure")<{
  readonly cause?: unknown;
  readonly failure?: FailureDetail;
  readonly operation: SessionCreationOperation;
  readonly state?: Session["state"];
}> {}

type ItemContext<TError> = {
  readonly client: SessionCreationEffectClient<TError>;
  readonly nextId: NextIdentifier;
  readonly outcome: Ref.Ref<Outcome>;
  readonly plan: SessionCreationPlan;
  readonly publish: Effect.Effect<void>;
  readonly until: RunOptions["until"];
};

const update = <TError>(
  context: ItemContext<TError>,
  change: (outcome: Outcome) => Outcome,
) => Ref.update(context.outcome, change).pipe(Effect.andThen(context.publish));

type Step<TError, TParameters, TResult> = {
  readonly operation: SessionCreationOperation;
  readonly parameters: TParameters;
  readonly record: (sent: Outcome["sent"]) => Outcome["sent"];
  readonly request: (
    parameters: TParameters,
    options: { readonly messageId: string },
  ) => Effect.Effect<TResult, TError>;
};

/** Records the request before sending it, so a retry replays the same body. */
const send = <TError, TParameters, TResult>(
  context: ItemContext<TError>,
  step: Step<TError, TParameters, TResult>,
): Effect.Effect<TResult, StepFailure> =>
  update(context, ({ error: _error, ...outcome }) => ({
    ...outcome,
    sent: step.record(outcome.sent),
  })).pipe(
    Effect.andThen(context.nextId("request")),
    Effect.flatMap((messageId) => step.request(step.parameters, { messageId })),
    Effect.mapError(
      (cause) => new StepFailure({ cause, operation: step.operation }),
    ),
  );

const sentBefore = <TError>(context: ItemContext<TError>) =>
  Effect.map(Ref.get(context.outcome), (outcome) => outcome.sent);

const createStep = <TError>(
  context: ItemContext<TError>,
  item: SessionCreationItem,
) =>
  Effect.gen(function* () {
    const parameters: SessionCreateParameters = (yield* sentBefore(context))
      .create ?? {
      ...context.plan.session,
      commandId: item.commands.create,
      expectedRevision: "0",
      workspaceId: context.plan.workspaceId,
    };
    const result = yield* send(context, {
      operation: "session.create",
      parameters,
      record: (sent) => ({ ...sent, create: parameters }),
      request: context.client.createSession,
    });
    yield* update(context, (outcome) => ({
      ...outcome,
      receipts: { ...outcome.receipts, create: result.receipt },
      sessionId: result.session.id,
      stage: "created",
    }));
    return result.session;
  });

const startStep = <TError>(
  context: ItemContext<TError>,
  item: SessionCreationItem,
  session: Session,
) =>
  Effect.gen(function* () {
    const parameters: SessionStartParameters = (yield* sentBefore(context))
      .start ?? {
      commandId: item.commands.start,
      expectedRevision: session.revision,
      sessionId: session.id,
    };
    const result = yield* send(context, {
      operation: "session.start",
      parameters,
      record: (sent) => ({ ...sent, start: parameters }),
      request: context.client.startSession,
    });
    yield* update(context, (outcome) => ({
      ...outcome,
      receipts: { ...outcome.receipts, start: result.receipt },
      stage: "started",
    }));
  });

const runningStep = <TError>(context: ItemContext<TError>, sessionId: string) =>
  awaitSessionRunningWith(context.client, sessionId, {
    deadlineMilliseconds: RUNNING_DEADLINE_MILLISECONDS,
    nextId: context.nextId,
  }).pipe(
    Effect.mapError(
      (cause) => new StepFailure({ cause, operation: "session.show" }),
    ),
    Effect.filterOrFail(
      (session) => session.state === "running",
      (session) =>
        new StepFailure({
          operation: "session.show",
          state: session.state,
          ...(session.failure === undefined
            ? {}
            : { failure: session.failure }),
        }),
    ),
    Effect.tap(() =>
      update(context, (outcome) => ({ ...outcome, stage: "running" })),
    ),
  );

const sendStep = <TError>(
  context: ItemContext<TError>,
  item: SessionCreationItem & { readonly task: string },
  session: Session,
) =>
  Effect.gen(function* () {
    const parameters: TurnSendParameters = (yield* sentBefore(context))
      .send ?? {
      commandId: item.commands.send,
      expectedRevision: session.revision,
      input: { text: item.task, type: "text" },
      sessionId: session.id,
    };
    const result = yield* send(context, {
      operation: "turn.send",
      parameters,
      record: (sent) => ({ ...sent, send: parameters }),
      request: context.client.sendTurn,
    });
    yield* update(context, (outcome) => ({
      ...outcome,
      receipts: { ...outcome.receipts, send: result.receipt },
      stage: "sent",
      turnId: result.turn.id,
    }));
  });

/** The command ID a failed mutation step sent. */
const failedCommand = (
  sent: Outcome["sent"],
  operationId: SessionCreationOperation,
): string | undefined => {
  switch (operationId) {
    case "session.create":
      return sent.create?.commandId;
    case "session.start":
      return sent.start?.commandId;
    case "turn.send":
      return sent.send?.commandId;
    case "session.show":
      return undefined;
  }
};

/**
 * A Session that never ran counts as refused; `classifyClientError` names
 * any other failure. A failed mutation keeps its command ID to reconcile.
 */
const failedOutcome = (outcome: Outcome, failure: StepFailure): Outcome => {
  const operationId = failure.operation;
  const error =
    failure.state === undefined
      ? classifyClientError(failure.cause, {
          mutation: operationId !== "session.show",
          operationId,
        })
      : {
          _tag: "MaiaError" as const,
          code: `session_${failure.state}`,
          kind: "refused" as const,
          operationId,
          retryable: !STOPPED_STATES.has(failure.state),
        };
  const commandId = failedCommand(outcome.sent, operationId);
  return {
    ...outcome,
    error: {
      ...error,
      ...(commandId === undefined ? {} : { commandId }),
      ...(failure.failure === undefined ? {} : { failure: failure.failure }),
      operationId,
    },
    stage: error.kind === "outcome_unknown" ? "unknown" : "refused",
  };
};

const runItem = <TError>(
  context: ItemContext<TError>,
  item: SessionCreationItem,
) =>
  Effect.gen(function* () {
    const created = yield* createStep(context, item);
    if (context.until === "created") return;
    yield* startStep(context, item, created);
    const { task } = item;
    if (task === undefined) return;
    const replay = (yield* sentBefore(context)).send !== undefined;
    const running = replay ? created : yield* runningStep(context, created.id);
    yield* sendStep(context, { ...item, task }, running);
  }).pipe(
    Effect.catch((error) =>
      update(context, (outcome) => failedOutcome(outcome, error)),
    ),
  );

const pending = (item: SessionCreationItem): Outcome => ({
  index: item.index,
  receipts: {},
  sent: {},
  stage: "pending",
});

type RunOptions = {
  readonly nextId: NextIdentifier;
  readonly previous?: readonly SessionCreationOutcome[];
  readonly report?: (
    outcomes: readonly SessionCreationOutcome[],
  ) => Effect.Effect<void>;
  /**
   * Stops each item once its Session exists: nothing starts and no task is
   * sent. A later run of the same plan replays the create and goes on.
   */
  readonly until?: "created";
};

const publisher = (
  outcomes: readonly Ref.Ref<Outcome>[],
  report: RunOptions["report"],
): Effect.Effect<void> =>
  report === undefined
    ? Effect.void
    : Effect.flatMap(Effect.forEach(outcomes, Ref.get), report);

/** Whether a previous outcome recorded this plan item's own requests. */
const belongsTo = (
  plan: SessionCreationPlan,
  item: SessionCreationItem,
  { sent }: Outcome,
): boolean =>
  (sent.create === undefined ||
    (sent.create.commandId === item.commands.create &&
      sent.create.workspaceId === plan.workspaceId)) &&
  (sent.start === undefined || sent.start.commandId === item.commands.start) &&
  (sent.send === undefined ||
    (sent.send.commandId === item.commands.send &&
      sent.send.input.text === item.task));

const foreign = (item: SessionCreationItem): Outcome => ({
  error: {
    _tag: "MaiaError",
    code: "previous_mismatch",
    kind: "invalid",
    operationId: "session.create",
    retryable: false,
  },
  index: item.index,
  receipts: {},
  sent: {},
  stage: "refused",
});

/**
 * Each item's starting outcome: its previous one when that recorded this
 * plan's own requests, a refusal that sends nothing when it did not, or a
 * fresh one.
 */
const startingOutcomes = (
  plan: SessionCreationPlan,
  previous: readonly SessionCreationOutcome[] | undefined,
): readonly (readonly [Outcome, boolean])[] =>
  plan.items.map((item) => {
    const prior = previous?.find((outcome) => outcome.index === item.index);
    if (prior === undefined) return [pending(item), true];
    return belongsTo(plan, item, prior)
      ? [prior, !sessionCreationSettled(prior, item)]
      : [foreign(item), false];
  });

/**
 * Runs a plan's unsettled items, at most four at a time, and never fails:
 * each item's failure is its outcome. A previous outcome keeps its sent
 * requests, so a retry replays the same command IDs and bodies.
 */
export const createSessionsWith = <TError>(
  client: SessionCreationEffectClient<TError>,
  plan: SessionCreationPlan,
  options: RunOptions,
): Effect.Effect<readonly SessionCreationOutcome[]> =>
  Effect.gen(function* () {
    const starting = startingOutcomes(plan, options.previous);
    const outcomes = yield* Effect.forEach(starting, ([outcome]) =>
      Ref.make(outcome),
    );
    const publish = publisher(outcomes, options.report);
    const { nextId, until } = options;
    yield* publish;
    yield* Effect.forEach(
      plan.items,
      (item, index) => {
        const outcome = outcomes[index];
        return outcome === undefined || starting[index]?.[1] !== true
          ? Effect.void
          : runItem({ client, nextId, outcome, plan, publish, until }, item);
      },
      { concurrency: ITEM_CONCURRENCY, discard: true },
    );
    return yield* Effect.forEach(outcomes, Ref.get);
  });

/** Command and request IDs from the Crypto service: `<prefix>_` and 32 hex digits. */
const cryptoIdentifier =
  (crypto: Crypto.Crypto): NextIdentifier =>
  (prefix) =>
    Effect.map(
      Effect.orDie(crypto.randomUUIDv4),
      (uuid) => `${prefix}_${uuid.replaceAll("-", "")}`,
    );

const withCrypto = <TValue, TError>(
  program: (nextId: NextIdentifier) => Effect.Effect<TValue, TError>,
): Effect.Effect<TValue, TError, Crypto.Crypto> =>
  Effect.flatMap(Crypto.Crypto, (crypto) => program(cryptoIdentifier(crypto)));

/** `planSessionCreation` for Effect programs; IDs come from the Crypto service. */
export const planSessionCreationEffect = (
  client: SessionCreationEffectClient,
  input: SessionCreationInput,
): Effect.Effect<SessionCreationPlan, MaiaClientError, Crypto.Crypto> =>
  withCrypto((nextId) => planSessionCreationWith(client, input, nextId));

/** `createSessions` for Effect programs; IDs come from the Crypto service. */
export const createSessionsEffect = (
  client: SessionCreationEffectClient,
  plan: SessionCreationPlan,
  options: Omit<RunOptions, "nextId"> = {},
): Effect.Effect<readonly SessionCreationOutcome[], never, Crypto.Crypto> =>
  withCrypto((nextId) =>
    createSessionsWith(client, plan, { ...options, nextId }),
  );

/** `awaitSessionRunning` for Effect programs; IDs come from the Crypto service. */
export const awaitSessionRunningEffect = (
  client: Pick<SessionCreationEffectClient, "showSession">,
  sessionId: string,
  deadlineMilliseconds: number,
): Effect.Effect<Session, MaiaClientError, Crypto.Crypto> =>
  withCrypto((nextId) =>
    awaitSessionRunningWith(client, sessionId, {
      deadlineMilliseconds,
      nextId,
    }),
  );

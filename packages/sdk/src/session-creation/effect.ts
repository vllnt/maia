import {
  type FailureDetail,
  type ReceiptGetResult,
  type Session,
  type SessionCreateParameters,
  type SessionDefaultsShowParameters,
  type SessionDefaultsShowResult,
  type SessionStartParameters,
  type Turn,
  turnSchema,
  type TurnSendParameters,
  type Workspace,
} from "@maiaos/protocol";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

import type { LocalNodeEffectCallClient } from "../call/index.js";
import type { LocalNodeClient } from "../client/index.js";
import { readEveryPage } from "../list-pages/effect.js";
import type { EffectClient } from "../request/effect.js";
import { classifyClientError, MaiaClientError } from "../request/index.js";

import {
  type Receipt,
  SUCCESSOR_RUNNING_DEADLINE_MILLISECONDS,
  type SuccessorClient,
} from "./successor.js";
import {
  orderExecutionWorkspaces,
  type SessionCreationClient,
  type SessionCreationInput,
  type SessionCreationItem,
  type SessionCreationOperation,
  type SessionCreationOutcome,
  type SessionCreationPlan,
  sessionCreationSettled,
  type SessionCreationTemplate,
  splitTasks,
} from "./tasks.js";

export {
  type HandedOff,
  handOffToSuccessor,
  type Successor,
  SUCCESSOR_RUNNING_DEADLINE_MILLISECONDS,
  type SuccessorClient,
  SuccessorNotRunning,
} from "./successor.js";

/**
 * The operations a batch composes, as Effect values failing with `TError`.
 * The typed call reads `session.defaults.show`; a client without it plans a
 * batch that names its Project or Workspace and its selection.
 */
export type SessionCreationEffectClient<TError = MaiaClientError> =
  EffectClient<SessionCreationClient, TError> &
    Partial<LocalNodeEffectCallClient<TError>>;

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

/**
 * A Promise client's operations as Effect values; interruption aborts the
 * request. The typed call takes the method first, so it stays out.
 */
export const fromPromiseClient = <
  TClient extends Partial<SessionCreationClient>,
>(
  client: TClient,
): EffectClient<TClient, unknown> =>
  // The mapped entries keep every operation name and parameter list.
  Object.fromEntries(
    Object.entries<PromiseOperation>(client as Record<string, PromiseOperation>)
      .filter(([name]) => name !== "call")
      .map(([name, operation]) => [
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
        invalid(
          `The Project has no ready execution Workspace${workspaceId === undefined ? "" : " by that ID"}.`,
        ),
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
  return readEveryPage((afterCursor = "0") =>
    nextId("request").pipe(
      Effect.flatMap((messageId) =>
        client.listWorkspaces(
          { afterCursor, limit: WORKSPACE_PAGE, projectId },
          { messageId },
        ),
      ),
    ),
  ).pipe(Effect.flatMap(({ items }) => pickWorkspace(items, workspaceId)));
};

const NAMED_SELECTION = [
  "agentId",
  "connectionId",
  "definitionRef",
  "executor",
] as const;

/** A batch takes the default when it asks for one and names no selection. */
const wantsDefault = (input: SessionCreationInput): boolean =>
  input.defaults === true &&
  NAMED_SELECTION.every((field) => input.session[field] === undefined);

/** Whose default the batch asks the Node for: its Project's, else its Workspace's Project's. */
const defaultsTarget = (
  input: SessionCreationInput,
): SessionDefaultsShowParameters | undefined => {
  if (!wantsDefault(input)) return undefined;
  if (input.projectId !== undefined) return { projectId: input.projectId };
  return input.workspaceId === undefined
    ? undefined
    : { workspaceId: input.workspaceId };
};

/** The session on the person's last-used executor; a named model or effort wins, and a worktree needs one. */
const withDefault = (
  session: SessionCreationTemplate,
  executor: SessionDefaultsShowResult["executor"],
): Effect.Effect<SessionCreationTemplate, MaiaClientError> => {
  if (executor === undefined)
    return session.effort === undefined &&
      session.model === undefined &&
      session.worktree === undefined
      ? Effect.succeed(session)
      : Effect.fail(
          invalid(
            "The Project has no last-used harness for this person: name a harness or an account with the model, effort or base.",
          ),
        );
  const model = session.model ?? executor.model;
  const effort = session.effort ?? executor.effort;
  return Effect.succeed({
    ...session,
    connectionId: executor.connectionId,
    executor: executor.kind,
    ...(effort === undefined ? {} : { effort }),
    ...(model === undefined ? {} : { model }),
  });
};

/** The session with the selection the Node's defaults read gives, when the batch asks for it. */
const resolveDefaults = <TError>(
  client: SessionCreationEffectClient<TError>,
  input: SessionCreationInput,
  nextId: NextIdentifier,
): Effect.Effect<SessionCreationTemplate, MaiaClientError | TError> => {
  const target = defaultsTarget(input);
  if (target === undefined) return Effect.succeed(input.session);
  const { call } = client;
  if (call === undefined)
    return Effect.fail(
      invalid("This client cannot read the Node's Session defaults."),
    );
  return nextId("request").pipe(
    Effect.flatMap((messageId) =>
      call("session.defaults.show", target, { messageId }),
    ),
    Effect.flatMap((found) => withDefault(input.session, found.executor)),
  );
};

const mintCommands = (nextId: NextIdentifier) =>
  Effect.all({
    create: nextId("command"),
    send: nextId("command"),
    start: nextId("command"),
  });

/**
 * Splits the input, reads the person's default selection when the input asks
 * for it and names none, chooses the Workspace and mints each command ID once.
 */
export const planSessionCreationWith = <TError>(
  client: SessionCreationEffectClient<TError>,
  input: SessionCreationInput,
  nextId: NextIdentifier,
): Effect.Effect<SessionCreationPlan, MaiaClientError | TError> =>
  Effect.gen(function* () {
    const { accepted, refusals } = splitTasks(input);
    if (accepted.length === 0)
      return yield* Effect.fail(invalid("Add at least one task line."));
    const session = yield* resolveDefaults(client, input, nextId);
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
    return { items, refusals, session, workspaceId };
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
 * Whether a wait for a running Session can end: it runs or stops, or it
 * recovers with a `recovery` reason, which the Node records once it stops
 * retrying and clears in the transaction of a resume.
 */
const settled = (session: Session): boolean =>
  SETTLED_STATES.has(session.state) ||
  (session.state === "recovering" && session.recovery !== undefined);

/**
 * Polls `session.show` with backoff until the Session runs or stops, or the
 * Node stops retrying its recovery. At the deadline it returns the last state
 * seen, so the caller reads `state` instead of guessing.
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
        until: settled,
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
  /** The command a failed step names when this run recorded no request for it. */
  readonly commandId?: string;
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
    return result;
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

/** What the item's task looks like as the Node committed it, from this run's create. */
type ItemSend = {
  readonly actorId: string;
  readonly commandId: string;
  readonly sessionId: string;
  readonly task: string;
};

/**
 * The Node's record of the send's command, or none: a command the Node does
 * not hold, and a credential that may not read receipts (`role_denied`),
 * leave the item to its send. Any other failure stays.
 */
const sendRecordOrNone = <TError>(
  found: Effect.Effect<ReceiptGetResult, TError>,
): Effect.Effect<ReceiptGetResult | undefined, MaiaClientError | TError> =>
  found.pipe(
    Effect.catchIf(
      (error) => {
        const { code, kind } = classifyClientError(error, { mutation: false });
        return kind === "not_found" || code === "role_denied";
      },
      () => Effect.undefined,
    ),
  );

/**
 * The turn of a record that is this item's task: a `turn.send` receipt of
 * the send's command, from the create's actor, whose stored turn is the
 * receipt's target, on the created Session, with the task as its text.
 */
const itemTurn = (
  record: ReceiptGetResult | undefined,
  expected: ItemSend,
): Turn | undefined => {
  if (record === undefined) return undefined;
  const { receipt, result } = record;
  const turn = turnSchema.safeParse(result);
  return receipt.method === "turn.send" &&
    receipt.commandId === expected.commandId &&
    receipt.target.type === "turn" &&
    receipt.actorId === expected.actorId &&
    turn.success &&
    turn.data.attachments === undefined &&
    turn.data.id === receipt.target.id &&
    turn.data.sessionId === expected.sessionId &&
    turn.data.input.type === "text" &&
    turn.data.input.text === expected.task
    ? turn.data
    : undefined;
};

/** The item's task as the Node commits it: the create's actor, the send's command, the created Session. */
const itemSendOf = (
  created: { readonly receipt: Receipt; readonly session: Session },
  item: SessionCreationItem & { readonly task: string },
): ItemSend => ({
  actorId: created.receipt.actorId,
  commandId: item.commands.send,
  sessionId: created.session.id,
  task: item.task,
});

/** Settles the item on a record that is its task, with the task it recovered; false on any other. */
const settleRecovered = <TError>(
  context: ItemContext<TError>,
  record: ReceiptGetResult | undefined,
  expected: ItemSend,
): Effect.Effect<boolean> => {
  const turn = itemTurn(record, expected);
  return record === undefined || turn === undefined
    ? Effect.succeed(false)
    : update(context, (outcome) => ({
        ...outcome,
        receipts: { ...outcome.receipts, send: record.receipt },
        recoveredTask: expected.task,
        stage: "sent",
        turnId: turn.id,
      })).pipe(Effect.as(true));
};

/**
 * Whether an earlier run committed the item's task, though this run holds no
 * record of its send: the Node's receipt of the send's command, bound to this
 * item, settles it, so a retry returns the first turn and never sends the
 * task again at a newer revision, which the Node refuses as other input under
 * a used command ID. Any other record leaves the item to its send, which the
 * Node refuses when the command ID holds other input.
 */
const sentEarlier = <TError>(
  context: ItemContext<TError>,
  created: { readonly receipt: Receipt; readonly session: Session },
  item: SessionCreationItem & { readonly task: string },
): Effect.Effect<boolean, StepFailure> => {
  const expected = itemSendOf(created, item);
  return sendRecordOrNone(
    withMessageId(
      context.nextId,
      context.client.getReceipt,
    )({ commandId: expected.commandId }),
  ).pipe(
    Effect.mapError(
      (cause) =>
        new StepFailure({
          cause,
          commandId: expected.commandId,
          operation: "turn.send",
        }),
    ),
    Effect.flatMap((record) => settleRecovered(context, record, expected)),
  );
};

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
  const commandId =
    failure.commandId ?? failedCommand(outcome.sent, operationId);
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
    const { delivery, session } = created;
    if (context.until === "created") return;
    yield* startStep(context, item, session);
    const { task } = item;
    if (task === undefined) return;
    const replay = (yield* sentBefore(context)).send !== undefined;
    // A new create follows no earlier send: the Node replayed every create an earlier run sent.
    if (
      !replay &&
      delivery !== "new" &&
      (yield* sentEarlier(context, created, { ...item, task }))
    )
      return;
    const running = replay ? session : yield* runningStep(context, session.id);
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

/**
 * Whether a previous outcome's send is this item's task under its send
 * command: the request it recorded, or the committed send it recovered from
 * the Node's receipt. A sent outcome bound to neither belongs to no item.
 */
const sendBelongs = (
  item: SessionCreationItem,
  { receipts, recoveredTask, sent, stage }: Outcome,
): boolean => {
  if (sent.send !== undefined)
    return (
      sent.send.commandId === item.commands.send &&
      sent.send.input.text === item.task
    );
  if (receipts.send !== undefined)
    return (
      receipts.send.commandId === item.commands.send &&
      recoveredTask === item.task
    );
  return stage !== "sent";
};

/** Whether a previous outcome recorded this plan item's own requests. */
const belongsTo = (
  plan: SessionCreationPlan,
  item: SessionCreationItem,
  outcome: Outcome,
): boolean => {
  const { sent } = outcome;
  return (
    (sent.create === undefined ||
      (sent.create.commandId === item.commands.create &&
        sent.create.workspaceId === plan.workspaceId)) &&
    (sent.start === undefined ||
      sent.start.commandId === item.commands.start) &&
    sendBelongs(item, outcome)
  );
};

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

/** Command and request IDs from the SecureRandom service: `<prefix>_` and 32 hex digits. */
const cryptoIdentifier =
  (crypto: SecureRandom.SecureRandom["Service"]): NextIdentifier =>
  (prefix) =>
    Effect.map(
      Effect.orDie(crypto.uuidV4()),
      (uuid) => `${prefix}_${uuid.replaceAll("-", "")}`,
    );

const withCrypto = <TValue, TError>(
  program: (nextId: NextIdentifier) => Effect.Effect<TValue, TError>,
): Effect.Effect<TValue, TError, SecureRandom.SecureRandom> =>
  Effect.flatMap(SecureRandom.SecureRandom, (crypto) =>
    program(cryptoIdentifier(crypto)),
  );

/** `planSessionCreation` for Effect programs; IDs come from the SecureRandom service. */
export const planSessionCreationEffect = (
  client: SessionCreationEffectClient,
  input: SessionCreationInput,
): Effect.Effect<
  SessionCreationPlan,
  MaiaClientError,
  SecureRandom.SecureRandom
> => withCrypto((nextId) => planSessionCreationWith(client, input, nextId));

/** `createSessions` for Effect programs; IDs come from the SecureRandom service. */
export const createSessionsEffect = (
  client: SessionCreationEffectClient,
  plan: SessionCreationPlan,
  options: Omit<RunOptions, "nextId"> = {},
): Effect.Effect<
  readonly SessionCreationOutcome[],
  never,
  SecureRandom.SecureRandom
> =>
  withCrypto((nextId) =>
    createSessionsWith(client, plan, { ...options, nextId }),
  );

/** `awaitSessionRunning` for Effect programs; IDs come from the SecureRandom service. */
export const awaitSessionRunningEffect = (
  client: Pick<SessionCreationEffectClient, "showSession">,
  sessionId: string,
  deadlineMilliseconds: number,
): Effect.Effect<Session, MaiaClientError, SecureRandom.SecureRandom> =>
  withCrypto((nextId) =>
    awaitSessionRunningWith(client, sessionId, {
      deadlineMilliseconds,
      nextId,
    }),
  );

/** One request of an SDK client under a fresh message ID. */
const withMessageId =
  <TParameters, TResult, TError>(
    nextId: NextIdentifier,
    request: (
      parameters: TParameters,
      options: { readonly messageId: string },
    ) => Effect.Effect<TResult, TError>,
  ) =>
  (parameters: TParameters): Effect.Effect<TResult, TError> =>
    Effect.flatMap(nextId("request"), (messageId) =>
      request(parameters, { messageId }),
    );

/** A receipt the Node does not hold reads as none; any other failure stays. */
const receiptOrNone = <TError>(
  found: Effect.Effect<{ readonly receipt: Receipt }, TError>,
): Effect.Effect<Receipt | undefined, MaiaClientError | TError> =>
  found.pipe(
    Effect.map(({ receipt }): Receipt | undefined => receipt),
    Effect.catchIf(
      (error) =>
        classifyClientError(error, { mutation: false }).kind === "not_found",
      () => Effect.undefined,
    ),
  );

/** `handOffToSuccessor`'s requests on an SDK client, each under a fresh message ID. */
export const successorClientOf = <TError>(
  client: EffectClient<
    Pick<
      LocalNodeClient,
      "getReceipt" | "sendTurn" | "showSession" | "startSession"
    >,
    TError
  >,
  nextId: NextIdentifier,
): SuccessorClient<MaiaClientError | TError> => ({
  awaitRunning: (sessionId) =>
    awaitSessionRunningWith(client, sessionId, {
      deadlineMilliseconds: SUCCESSOR_RUNNING_DEADLINE_MILLISECONDS,
      nextId,
    }),
  findReceipt: (commandId) =>
    receiptOrNone(withMessageId(nextId, client.getReceipt)({ commandId })),
  sendTurn: withMessageId(nextId, client.sendTurn),
  startSession: withMessageId(nextId, client.startSession),
});

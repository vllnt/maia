import {
  type Connection,
  connectionModelIdSchema,
  sessionBaseRefSchema,
  type SessionCreateParameters,
  type SessionStartParameters,
  type TurnSendParameters,
  type Workspace,
} from "@maiaos/sdk";
import {
  Clock,
  Duration,
  Effect,
  Option,
  Ref,
  Schedule,
  Semaphore,
} from "effect";

import { nextCompactId } from "../id-generator/index.js";

import {
  type CockpitClient,
  CockpitError,
  type CockpitErrorReason,
  mutate,
  read,
} from "./client.js";

export type ExecutorKind = "claude-code" | "codex-cli";

/**
 * What a person asked for. `bulk` turns every non-empty line into one
 * Session whose first turn is that line; `single` makes one Session and
 * sends the whole text, if any, as its first turn.
 */
export type CreationDraft = {
  /**
   * A branch, tag or commit: each Session codes in its own worktree from
   * it. Without one, Sessions run in the execution Workspace itself.
   */
  readonly baseRef?: string;
  /** A named account or gateway; without it the Node picks an account. */
  readonly connectionId?: string;
  readonly executor: ExecutorKind;
  readonly mode: "bulk" | "single";
  /** A model the gateway serves; a vendor account refuses one. */
  readonly model?: string;
  readonly projectId: string;
  readonly text: string;
  /** A ready execution Workspace of the Project; the main checkout by default. */
  readonly workspaceId?: string;
};

/**
 * How the batch reaches the Node. Today every item becomes an executor
 * Session; the S19 Run ledger adds `"run-ledger"` here, with the same
 * preview, confirmation and per-item outcomes.
 */
export type CreationDispatch = "sessions";

export type CreationItem = {
  readonly commands: {
    readonly create: string;
    readonly send: string;
    readonly start: string;
  };
  readonly index: number;
  readonly task?: string;
};

export type LineRefusal = {
  readonly line: number;
  readonly reason: "over_batch_limit" | "too_long";
};

export type ConnectionSummary = Pick<
  Connection,
  | "connectionId"
  | "executor"
  | "limitedUntil"
  | "maxConcurrentSessions"
  | "name"
  | "state"
>;

/**
 * The exact batch a person confirms. `digest` covers every target, task
 * and command ID, so a confirmation binds to this list and nothing else.
 */
export type CreationPreview = {
  readonly baseRef?: string;
  readonly connection?: ConnectionSummary;
  readonly digest: string;
  readonly dispatch: CreationDispatch;
  readonly executor: ExecutorKind;
  readonly expiresAt: number;
  readonly items: readonly CreationItem[];
  readonly model?: string;
  readonly previewId: string;
  readonly projectId: string;
  readonly refusals: readonly LineRefusal[];
  readonly warnings: readonly string[];
  readonly workspaceId: string;
  readonly workspaceName: string;
};

export type CreationStage =
  | "created"
  | "creating"
  | "pending"
  | "refused"
  | "running"
  | "sending"
  | "sent"
  | "starting"
  | "unknown";

/** The requests already sent for an item, replayed unchanged on retry. */
type SentRequests = {
  readonly create?: SessionCreateParameters;
  readonly send?: TurnSendParameters;
  readonly start?: SessionStartParameters;
};

export type CreationOutcome = {
  readonly error?: {
    readonly code?: string;
    readonly operation: string;
    readonly reason: CockpitErrorReason;
  };
  readonly index: number;
  readonly receipts: readonly {
    readonly commandId: string;
    readonly delivery: "duplicate" | "new";
    readonly method: string;
    readonly receiptId: string;
  }[];
  readonly sent: SentRequests;
  readonly sessionId?: string;
  readonly stage: CreationStage;
  readonly turnId?: string;
};

/** One batch never exceeds what `session.observe` can follow by ID. */
export const MAX_CREATION_BATCH = 32;
/** The largest task one Session takes, in UTF-8 bytes. */
export const MAX_TASK_BYTES = 16 * 1024;
const PREVIEW_LIFETIME = Duration.minutes(5);
const ITEM_CONCURRENCY = 4;
const READY_DEADLINE = Duration.seconds(120);

const utf8 = new TextEncoder();

/** Lines of a draft, with their 1-based line numbers. */
const taskLines = (draft: CreationDraft) => {
  if (draft.mode === "single") {
    const task = draft.text.trim();
    return [{ line: 1, task: task === "" ? undefined : task }];
  }
  return draft.text
    .split(/\r?\n/u)
    .map((text, index) => ({ line: index + 1, task: text.trim() }))
    .filter((entry) => entry.task !== "");
};

const FNV_PRIME = 16_777_619;
const FNV_OFFSET = 2_166_136_261;
const FNV_SECOND_OFFSET = 3_421_674_724;

/** Two FNV-1a lanes in hex; binds a confirmation, grants no authority. */
export const previewDigest = (text: string): string => {
  const [high, low] = [...utf8.encode(text)].reduce<readonly [number, number]>(
    ([upper, lower], byte) => [
      Math.imul(upper ^ byte, FNV_PRIME) >>> 0,
      Math.imul(lower ^ byte, FNV_PRIME) >>> 0,
    ],
    [FNV_OFFSET, FNV_SECOND_OFFSET],
  );
  return `${high.toString(16).padStart(8, "0")}${low.toString(16).padStart(8, "0")}`;
};

const canonical = (preview: Omit<CreationPreview, "digest">): string =>
  JSON.stringify([
    preview.previewId,
    preview.dispatch,
    preview.projectId,
    preview.workspaceId,
    preview.workspaceName,
    preview.executor,
    preview.connection?.connectionId ?? "",
    preview.model ?? "",
    preview.baseRef ?? "",
    preview.expiresAt,
    preview.items.map((item) => [item.index, item.task ?? "", item.commands]),
  ]);

const invalid = (message: string) =>
  new CockpitError({ message, operation: "session.create", reason: "invalid" });

const splitLines = (draft: CreationDraft) => {
  const lines = taskLines(draft);
  const tooLong = lines.filter(
    (entry) =>
      entry.task !== undefined &&
      utf8.encode(entry.task).byteLength > MAX_TASK_BYTES,
  );
  const fitting = lines.filter((entry) => !tooLong.includes(entry));
  return {
    accepted: fitting.slice(0, MAX_CREATION_BATCH),
    refusals: [
      ...tooLong.map((entry) => ({
        line: entry.line,
        reason: "too_long" as const,
      })),
      ...fitting.slice(MAX_CREATION_BATCH).map((entry) => ({
        line: entry.line,
        reason: "over_batch_limit" as const,
      })),
    ].toSorted((left, right) => left.line - right.line),
  };
};

/** The executors a Session can run, as the protocol names them. */
export const EXECUTOR_KINDS: readonly ExecutorKind[] = [
  "codex-cli",
  "claude-code",
];

/** A gateway serves every executor; a vendor account serves its own. */
export const connectionsFor = (
  connections: readonly Connection[],
  executor: ExecutorKind,
): readonly Connection[] =>
  connections.filter(
    (connection) =>
      connection.executor === executor || connection.executor === "gateway",
  );

/** The enabled accounts and gateways that can run one executor, counted. */
/** A model is a choice on a gateway Connection, never on a vendor account. */
export const acceptsModel = (
  connections: readonly Pick<Connection, "connectionId" | "executor">[],
  connectionId?: string,
): boolean =>
  connections.some(
    (connection) =>
      connection.connectionId === connectionId &&
      connection.executor === "gateway",
  );

export type ExecutorStatus = {
  readonly accounts: number;
  readonly gateways: number;
  readonly kind: ExecutorKind;
};

export const executorStatuses = (
  connections: readonly Connection[],
): readonly ExecutorStatus[] =>
  EXECUTOR_KINDS.map((kind) => {
    const enabled = connectionsFor(connections, kind).filter(
      (connection) => connection.state === "enabled",
    );
    const gateways = enabled.filter(
      (connection) => connection.executor === "gateway",
    ).length;
    return { accounts: enabled.length - gateways, gateways, kind };
  });

/** Every account and gateway on the Node, for the creation sheet. */
export const listCreationConnections = (
  client: CockpitClient,
): Effect.Effect<readonly Connection[], CockpitError> =>
  read("connection.list", (options) =>
    client.listConnections({ limit: 50 }, options),
  ).pipe(Effect.map((page) => page.items));

const readConnections = (client: CockpitClient, executor: ExecutorKind) =>
  listCreationConnections(client).pipe(
    Effect.map((connections) => connectionsFor(connections, executor)),
  );

/** A named account or gateway a Session can bind to. */
export type ExecutorConnection = Connection;
/** A Project checkout a Session runs in. */
export type ExecutionWorkspace = Workspace;

/** A Project's ready execution Workspaces, the main checkout first. */
export const listExecutionWorkspaces = (
  client: CockpitClient,
  projectId: string,
): Effect.Effect<readonly ExecutionWorkspace[], CockpitError> =>
  read("workspace.list", (options) =>
    client.listWorkspaces({ afterCursor: "0", limit: 20, projectId }, options),
  ).pipe(
    Effect.map((page) =>
      page.items
        .filter((workspace) => workspace.state === "ready")
        .toSorted(
          (left, right) =>
            Number(right.kind === "local-main") -
              Number(left.kind === "local-main") ||
            left.name.localeCompare(right.name),
        ),
    ),
  );

const capacityWarnings = (
  connection: ConnectionSummary | undefined,
  count: number,
  now: number,
): readonly string[] => {
  if (connection === undefined) return [];
  return [
    ...(connection.state === "enabled"
      ? []
      : [
          `${connection.name} is ${connection.state}; the Node will refuse every item.`,
        ]),
    ...(connection.limitedUntil !== null &&
    Date.parse(connection.limitedUntil) > now
      ? [`${connection.name} is limited until ${connection.limitedUntil}.`]
      : []),
    ...(count > connection.maxConcurrentSessions
      ? [
          `${connection.name} runs at most ${String(connection.maxConcurrentSessions)} Sessions at once; the Node refuses items beyond its free slots.`,
        ]
      : []),
  ];
};

const chooseConnection = (
  connections: readonly Connection[],
  draft: CreationDraft,
): Effect.Effect<Option.Option<ConnectionSummary>, CockpitError> => {
  if (draft.connectionId === undefined) return Effect.succeed(Option.none());
  const found = connections.find(
    (connection) => connection.connectionId === draft.connectionId,
  );
  return found === undefined
    ? Effect.fail(
        invalid("That account is not a Connection for this executor."),
      )
    : Effect.succeed(
        Option.some({
          connectionId: found.connectionId,
          executor: found.executor,
          limitedUntil: found.limitedUntil,
          maxConcurrentSessions: found.maxConcurrentSessions,
          name: found.name,
          state: found.state,
        }),
      );
};

/**
 * The model and base ref, checked against the protocol before a preview:
 * a model needs a gateway Connection, and a base ref is a safe Git name.
 */
const chooseOptions = (
  draft: CreationDraft,
  connection?: ConnectionSummary,
): Effect.Effect<
  { readonly baseRef?: string; readonly model?: string },
  CockpitError
> => {
  const model = draft.model?.trim() ?? "";
  const baseRef = draft.baseRef?.trim() ?? "";
  if (
    model !== "" &&
    !acceptsModel(
      connection === undefined ? [] : [connection],
      draft.connectionId,
    )
  )
    return Effect.fail(invalid("Only a gateway Connection takes a model."));
  if (model !== "" && !connectionModelIdSchema.safeParse(model).success)
    return Effect.fail(invalid("That is not a model ID the gateway accepts."));
  if (baseRef !== "" && !sessionBaseRefSchema.safeParse(baseRef).success)
    return Effect.fail(invalid("That is not a branch, tag or commit name."));
  return Effect.succeed({
    ...(baseRef === "" ? {} : { baseRef }),
    ...(model === "" ? {} : { model }),
  });
};

const makeItems = (
  accepted: readonly { readonly task?: string }[],
): Effect.Effect<readonly CreationItem[]> =>
  Effect.forEach(accepted, (entry, index) =>
    Effect.all({
      create: nextCompactId("command"),
      send: nextCompactId("command"),
      start: nextCompactId("command"),
    }).pipe(
      Effect.map((commands) => ({
        commands,
        index,
        ...(entry.task === undefined ? {} : { task: entry.task }),
      })),
    ),
  );

/**
 * The execution Workspace the batch runs in. A named Workspace must be a
 * ready Workspace of this Project; without a name, the main checkout.
 */
const chooseWorkspace = (client: CockpitClient, draft: CreationDraft) =>
  Effect.flatMap(listExecutionWorkspaces(client, draft.projectId), (ready) => {
    const chosen =
      draft.workspaceId === undefined
        ? ready[0]
        : ready.find((workspace) => workspace.id === draft.workspaceId);
    return chosen === undefined
      ? Effect.fail(
          invalid("This Project has no ready execution Workspace by that ID."),
        )
      : Effect.succeed(chosen);
  });

/** The named account or gateway, with the model and base ref it allows. */
const chooseAccount = (client: CockpitClient, draft: CreationDraft) =>
  Effect.gen(function* () {
    const connections = yield* readConnections(client, draft.executor);
    const connection = Option.getOrUndefined(
      yield* chooseConnection(connections, draft),
    );
    return { connection, options: yield* chooseOptions(draft, connection) };
  });

/**
 * Builds the exact, bounded batch to confirm. Nothing reaches the Node
 * except the `connection.list` and `workspace.list` reads; this step chooses every command ID, so a
 * retry after an unknown outcome reuses it.
 */
export const previewCreation = (
  client: CockpitClient,
  draft: CreationDraft,
): Effect.Effect<CreationPreview, CockpitError> =>
  Effect.gen(function* () {
    const { accepted, refusals } = splitLines(draft);
    if (accepted.length === 0)
      return yield* invalid("Add at least one task line.");
    const workspace = yield* chooseWorkspace(client, draft);
    const { connection, options } = yield* chooseAccount(client, draft);
    const now = yield* Clock.currentTimeMillis;
    const unsigned = {
      ...options,
      ...(connection === undefined ? {} : { connection }),
      dispatch: "sessions" as const,
      executor: draft.executor,
      expiresAt: now + Duration.toMillis(PREVIEW_LIFETIME),
      items: yield* makeItems(accepted),
      previewId: yield* nextCompactId("preview"),
      projectId: draft.projectId,
      refusals,
      warnings: capacityWarnings(connection, accepted.length, now),
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    };
    return { ...unsigned, digest: previewDigest(canonical(unsigned)) };
  });

export type CreationReport = (
  outcomes: readonly CreationOutcome[],
) => Effect.Effect<void>;

type ItemContext = {
  readonly client: CockpitClient;
  readonly outcome: Ref.Ref<CreationOutcome>;
  readonly preview: CreationPreview;
  readonly publish: Effect.Effect<void>;
  readonly sends: Semaphore.Semaphore;
};

const update = (
  context: ItemContext,
  change: (outcome: CreationOutcome) => CreationOutcome,
) => Ref.update(context.outcome, change).pipe(Effect.andThen(context.publish));

const receipt = (
  commandId: string,
  result: {
    readonly delivery: "duplicate" | "new";
    readonly receipt: { readonly method: string; readonly receiptId: string };
  },
) => ({
  commandId,
  delivery: result.delivery,
  method: result.receipt.method,
  receiptId: result.receipt.receiptId,
});

const createParameters = (
  preview: CreationPreview,
  item: CreationItem,
): SessionCreateParameters => ({
  commandId: item.commands.create,
  expectedRevision: "0",
  workspaceId: preview.workspaceId,
  ...(preview.connection === undefined
    ? { executor: preview.executor }
    : { connectionId: preview.connection.connectionId }),
  ...(preview.connection?.executor === "gateway"
    ? { executor: preview.executor }
    : {}),
  ...(preview.model === undefined ? {} : { model: preview.model }),
  ...(preview.baseRef === undefined
    ? {}
    : { worktree: { baseRef: preview.baseRef } }),
});

const createStep = (context: ItemContext, item: CreationItem) =>
  Effect.gen(function* () {
    const sent = (yield* Ref.get(context.outcome)).sent;
    const parameters = sent.create ?? createParameters(context.preview, item);
    yield* update(context, ({ error: _error, ...outcome }) => ({
      ...outcome,
      sent: { ...outcome.sent, create: parameters },
      stage: "creating",
    }));
    const result = yield* mutate("session.create", (options) =>
      context.client.createSession(parameters, options),
    );
    if (result.session.projectId !== context.preview.projectId)
      return yield* new CockpitError({
        message: "The Node created the Session in another Project.",
        operation: "session.create",
        reason: "invalid",
      });
    yield* update(context, (outcome) => ({
      ...outcome,
      receipts: [...outcome.receipts, receipt(parameters.commandId, result)],
      sessionId: result.session.id,
      stage: "created",
    }));
    return result.session;
  });

const startStep = (
  context: ItemContext,
  item: CreationItem,
  session: { readonly id: string; readonly revision: string },
) =>
  Effect.gen(function* () {
    const parameters = (yield* Ref.get(context.outcome)).sent.start ?? {
      commandId: item.commands.start,
      expectedRevision: session.revision,
      sessionId: session.id,
    };
    yield* update(context, (outcome) => ({
      ...outcome,
      sent: { ...outcome.sent, start: parameters },
      stage: "starting",
    }));
    const result = yield* mutate("session.start", (options) =>
      context.client.startSession(parameters, options),
    );
    yield* update(context, (outcome) => ({
      ...outcome,
      receipts: [...outcome.receipts, receipt(parameters.commandId, result)],
    }));
  });

const notReady = (state: string) =>
  new CockpitError({
    code: `session_${state}`,
    message: "The Session runtime did not become ready.",
    operation: "session.start",
    reason: "refused",
  });

/** Polls `session.show` with backoff until the runtime accepts turns. */
const awaitRunning = (context: ItemContext, sessionId: string) =>
  read("session.show", (options) =>
    context.client.showSession({ sessionId }, options),
  ).pipe(
    Effect.flatMap((result) => {
      const { state } = result.session;
      if (state === "running") return Effect.succeed(result.session);
      if (state === "failed" || state === "stopped" || state === "stopping")
        return Effect.fail(notReady(state));
      return Effect.fail(notReady("starting"));
    }),
    Effect.retry({
      schedule: Schedule.min([
        Schedule.exponential("250 millis"),
        Schedule.spaced("2 seconds"),
      ]),
      while: (error) =>
        error.code === "session_starting" || error.reason === "offline",
    }),
    Effect.timeoutOrElse({
      duration: READY_DEADLINE,
      orElse: () => Effect.fail(notReady("starting")),
    }),
    Effect.tap(() =>
      update(context, (outcome) => ({ ...outcome, stage: "running" })),
    ),
  );

/** Sends one at a time: each may open the native confirmation sheet. */
const sendStep = (
  context: ItemContext,
  item: CreationItem & { readonly task: string },
  session: { readonly id: string; readonly revision: string },
) =>
  context.sends.withPermits(1)(
    Effect.gen(function* () {
      const parameters = (yield* Ref.get(context.outcome)).sent.send ?? {
        commandId: item.commands.send,
        expectedRevision: session.revision,
        input: { text: item.task, type: "text" as const },
        sessionId: session.id,
      };
      yield* update(context, (outcome) => ({
        ...outcome,
        sent: { ...outcome.sent, send: parameters },
        stage: "sending",
      }));
      const result = yield* mutate("turn.send", (options) =>
        context.client.sendTurn(parameters, options),
      );
      yield* update(context, (outcome) => ({
        ...outcome,
        receipts: [...outcome.receipts, receipt(parameters.commandId, result)],
        stage: "sent",
        turnId: result.turn.id,
      }));
    }),
  );

const runItem = (context: ItemContext, item: CreationItem) =>
  Effect.gen(function* () {
    const created = yield* createStep(context, item);
    yield* startStep(context, item, created);
    if (item.task === undefined) {
      yield* update(context, (outcome) => ({ ...outcome, stage: "created" }));
      return;
    }
    const running = yield* awaitRunning(context, created.id);
    yield* sendStep(context, { ...item, task: item.task }, running);
  }).pipe(
    Effect.catch((error) =>
      update(context, (outcome) => ({
        ...outcome,
        error: {
          ...(error.code === undefined ? {} : { code: error.code }),
          operation: error.operation,
          reason: error.reason,
        },
        stage: error.reason === "outcome_unknown" ? "unknown" : "refused",
      })),
    ),
  );

export type SessionCreation = {
  /**
   * Runs a confirmed preview once. The binding must name this preview and
   * its digest, before it expires; the client refuses a second confirmation.
   */
  readonly confirm: (
    preview: CreationPreview,
    binding: { readonly digest: string; readonly previewId: string },
    report: CreationReport,
  ) => Effect.Effect<readonly CreationOutcome[], CockpitError>;
  readonly preview: (
    draft: CreationDraft,
  ) => Effect.Effect<CreationPreview, CockpitError>;
  /**
   * Replays the items whose outcome is unknown or refused, with the same
   * command IDs and request bodies, so the Node returns the original
   * results instead of creating new Sessions.
   */
  readonly retry: (
    preview: CreationPreview,
    outcomes: readonly CreationOutcome[],
    report: CreationReport,
  ) => Effect.Effect<readonly CreationOutcome[], CockpitError>;
};

const pendingOutcome = (item: CreationItem): CreationOutcome => ({
  index: item.index,
  receipts: [],
  sent: {},
  stage: "pending",
});

type Batch = {
  readonly client: CockpitClient;
  readonly preview: CreationPreview;
  readonly report: CreationReport;
  readonly starting: readonly CreationOutcome[];
};

/** Settled items stay settled on retry: a sent turn is never resent. */
const settled = (prior: CreationOutcome, item: CreationItem): boolean =>
  prior.stage === "sent" ||
  (prior.stage === "created" && item.task === undefined);

const runBatch = ({ client, preview, report, starting }: Batch) =>
  Effect.gen(function* () {
    const references = yield* Effect.forEach(starting, (outcome) =>
      Ref.make(outcome),
    );
    const publish = Effect.forEach(references, Ref.get).pipe(
      Effect.flatMap(report),
    );
    const sends = yield* Semaphore.make(1);
    yield* publish;
    yield* Effect.forEach(
      preview.items,
      (item, index) => {
        const outcome = references[index];
        const prior = starting[index];
        return outcome === undefined ||
          prior === undefined ||
          settled(prior, item)
          ? Effect.void
          : runItem({ client, outcome, preview, publish, sends }, item);
      },
      { concurrency: ITEM_CONCURRENCY, discard: true },
    );
    return yield* Effect.forEach(references, Ref.get);
  });

const checkBinding = (
  preview: CreationPreview,
  binding: { readonly digest: string; readonly previewId: string },
  now: number,
): CockpitError | undefined => {
  const { digest, expiresAt, previewId, ...rest } = preview;
  if (
    binding.previewId !== previewId ||
    binding.digest !== digest ||
    previewDigest(canonical({ ...rest, expiresAt, previewId })) !== digest
  )
    return invalid("The confirmation does not match this preview.");
  return now > expiresAt
    ? invalid("This preview expired; prepare a new one.")
    : undefined;
};

const confirmOnce =
  (client: CockpitClient, confirmed: Ref.Ref<ReadonlySet<string>>) =>
  (
    preview: CreationPreview,
    binding: { readonly digest: string; readonly previewId: string },
    report: CreationReport,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const mismatch = checkBinding(preview, binding, now);
      if (mismatch !== undefined) return yield* mismatch;
      const first = yield* Ref.modify(confirmed, (ids) => [
        !ids.has(preview.previewId),
        new Set([...ids, preview.previewId]),
      ]);
      if (!first) return yield* invalid("This preview was already confirmed.");
      const starting = preview.items.map(pendingOutcome);
      return yield* runBatch({ client, preview, report, starting });
    });

export const makeSessionCreation = (
  client: CockpitClient,
): Effect.Effect<SessionCreation> =>
  Effect.map(Ref.make<ReadonlySet<string>>(new Set()), (confirmed) => ({
    confirm: confirmOnce(client, confirmed),
    preview: (draft) => previewCreation(client, draft),
    retry: (preview, outcomes, report) =>
      Effect.gen(function* () {
        if (!(yield* Ref.get(confirmed)).has(preview.previewId))
          return yield* invalid("Confirm this preview before retrying it.");
        return yield* runBatch({ client, preview, report, starting: outcomes });
      }),
  }));

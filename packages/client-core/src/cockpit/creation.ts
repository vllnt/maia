import {
  type Connection,
  connectionModelIdSchema,
  createSessions,
  type DetectedExecutor,
  type NewIdentifier,
  orderExecutionWorkspaces,
  planSessionCreation,
  sessionBaseRefSchema,
  type SessionCreationInput,
  type SessionCreationItem,
  type SessionCreationOutcome,
  type SessionCreationPlan,
  type SessionCreationRefusal,
  type SessionCreationStage,
  type SessionCreationTemplate,
  type Workspace,
} from "@maiaos/sdk";
import {
  type Cause,
  Clock,
  Duration,
  Effect,
  Fiber,
  Option,
  Queue,
  Random,
  Ref,
  Stream,
} from "effect";

import { nextCompactId } from "../id-generator/index.js";

import {
  type CockpitClient,
  CockpitError,
  read,
  toCockpitError,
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

/** One task of the batch, with the command IDs the SDK minted once. */
export type CreationItem = SessionCreationItem;
export type LineRefusal = SessionCreationRefusal;
export type CreationStage = SessionCreationStage;
/** One item's progress, as the SDK's batch reports it. */
export type CreationOutcome = SessionCreationOutcome;

/**
 * One item's result line: the Node's refusal, the command to reconcile after
 * an unknown outcome, and the receipt of its last committed step. Every
 * committed mutation ends in a receipt; this names it, never invents one.
 */
export const creationOutcomeDetail = ({
  error,
  receipts,
  stage,
}: CreationOutcome): string => {
  const committed = [receipts.create, receipts.start, receipts.send].filter(
    (receipt) => receipt !== undefined,
  );
  const last = committed.at(-1);
  const receipt =
    committed.length > 1
      ? `${String(committed.length)} receipts, last ${last?.receiptId ?? ""}`
      : `receipt ${last?.receiptId ?? ""}`;
  return [
    error === undefined
      ? ""
      : `${error.operationId}: ${error.code ?? error.kind}`,
    stage === "unknown" && error?.commandId !== undefined
      ? `check command ${error.commandId}`
      : "",
    last === undefined ? "" : receipt,
  ]
    .filter((part) => part !== "")
    .join(" · ");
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

/** One batch never exceeds what `session.observe` can follow by ID. */

/** The largest task one Session takes, in UTF-8 bytes. */

const PREVIEW_LIFETIME = Duration.minutes(5);

const utf8 = new TextEncoder();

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

const signed = (
  unsigned: Omit<CreationPreview, "digest">,
): CreationPreview => ({
  ...unsigned,
  digest: previewDigest(canonical(unsigned)),
});

const invalid = (message: string) =>
  new CockpitError({ message, operation: "session.create", reason: "invalid" });

/**
 * The SDK's batch mints command and request IDs through a synchronous
 * `newId`. This one draws from Effect's `Random`, like the package
 * `IdGenerator`, so a seeded `Random` keeps tests deterministic. The IDs
 * deduplicate commands and grant no authority.
 */
const randomNewId: Effect.Effect<NewIdentifier> = Effect.map(
  Effect.service(Random.Random),
  (random) => (prefix) =>
    `${prefix}_${Array.from({ length: 32 }, () =>
      Math.floor(random.nextDoubleUnsafe() * 16).toString(16),
    ).join("")}`,
);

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

/**
 * Whether this machine can run an executor, from `connection.detect`:
 * its CLI is missing, signed out, not yet approved, or ready. `unknown`
 * when the Node could not tell its sign-in or did not answer detection.
 */
export type ExecutorReadiness =
  "not-approved" | "not-installed" | "ready" | "signed-out" | "unknown";

const readinessOf = (detected?: DetectedExecutor): ExecutorReadiness => {
  if (detected === undefined) return "unknown";
  if (!detected.binary.found) return "not-installed";
  if (detected.auth === "none") return "signed-out";
  if (!detected.executableApproved) return "not-approved";
  return detected.auth === "unknown" ? "unknown" : "ready";
};

/** The enabled accounts and gateways that can run one executor, counted. */
export type ExecutorStatus = {
  readonly accounts: number;
  readonly gateways: number;
  readonly kind: ExecutorKind;
  /** Absent without detection; `unknown` when it did not name this one. */
  readonly readiness?: ExecutorReadiness;
};

export const executorStatuses = (
  connections: readonly Connection[],
  /** Empty when `connection.detect` failed, so every executor is unknown. */
  detected?: readonly DetectedExecutor[],
): readonly ExecutorStatus[] =>
  EXECUTOR_KINDS.map((kind) => {
    const enabled = connectionsFor(connections, kind).filter(
      (connection) => connection.state === "enabled",
    );
    const gateways = enabled.filter(
      (connection) => connection.executor === "gateway",
    ).length;
    const found = detected?.find((executor) => executor.executor === kind);
    return {
      accounts: enabled.length - gateways,
      gateways,
      kind,
      ...(detected === undefined ? {} : { readiness: readinessOf(found) }),
    };
  });

/** Every account and gateway on the Node, for the creation sheet. */
export const listCreationConnections = (
  client: CockpitClient,
): Effect.Effect<readonly Connection[], CockpitError> =>
  read("connection.list", (options) =>
    client.listConnections({ limit: 50 }, options),
  ).pipe(Effect.map((page) => page.items));

/** What the Node sees of the installed executor CLIs (`connection.detect`). */
export const detectExecutors = (
  client: CockpitClient,
): Effect.Effect<readonly DetectedExecutor[], CockpitError> =>
  read("connection.detect", (options) =>
    client.detectConnections({}, options),
  ).pipe(Effect.map((result) => result.executors));

/** A named account or gateway a Session can bind to. */
export type ExecutorConnection = Connection;
/** What the Node sees of one installed executor CLI. */
export type ExecutorDetection = DetectedExecutor;
/** A Project checkout a Session runs in. */
export type ExecutionWorkspace = Workspace;

/** A Project's ready execution Workspaces, the main checkout first. */
export const listExecutionWorkspaces = (
  client: CockpitClient,
  projectId: string,
): Effect.Effect<readonly ExecutionWorkspace[], CockpitError> =>
  read("workspace.list", (options) =>
    client.listWorkspaces({ afterCursor: "0", limit: 20, projectId }, options),
  ).pipe(Effect.map((page) => orderExecutionWorkspaces(page.items)));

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
    const connections = connectionsFor(
      yield* listCreationConnections(client),
      draft.executor,
    );
    const connection = Option.getOrUndefined(
      yield* chooseConnection(connections, draft),
    );
    const options = yield* chooseOptions(draft, connection);
    const choice = {
      ...options,
      ...(connection === undefined ? {} : { connection }),
      executor: draft.executor,
    };
    return { choice, connection };
  });

/** What `session.create` takes for every Session of a confirmed preview. */
const sessionTemplate = (
  preview: Pick<
    CreationPreview,
    "baseRef" | "connection" | "executor" | "model"
  >,
): SessionCreationTemplate => ({
  ...(preview.connection === undefined ||
  preview.connection.executor === "gateway"
    ? { executor: preview.executor }
    : {}),
  ...(preview.connection === undefined
    ? {}
    : { connectionId: preview.connection.connectionId }),
  ...(preview.model === undefined ? {} : { model: preview.model }),
  ...(preview.baseRef === undefined
    ? {}
    : { worktree: { baseRef: preview.baseRef } }),
});

/** The SDK's plan of the batch: its bounded tasks and their command IDs. */
const planTasks = (client: CockpitClient, input: SessionCreationInput) =>
  Effect.flatMap(randomNewId, (newId) =>
    Effect.tryPromise({
      catch: (error) => toCockpitError("session.create", error),
      try: (signal) => planSessionCreation(client, input, { newId, signal }),
    }),
  );

/**
 * Builds the exact, bounded batch to confirm. The SDK splits the tasks and
 * mints every command ID once, so a retry after an unknown outcome reuses
 * them. Nothing reaches the Node except the `connection.list` and
 * `workspace.list` reads.
 */
export const previewCreation = (
  client: CockpitClient,
  draft: CreationDraft,
): Effect.Effect<CreationPreview, CockpitError> =>
  Effect.gen(function* () {
    const workspace = yield* chooseWorkspace(client, draft);
    const { choice, connection } = yield* chooseAccount(client, draft);
    const plan = yield* planTasks(client, {
      session: sessionTemplate(choice),
      split: draft.mode === "bulk" ? "lines" : "whole",
      text: draft.text,
      workspaceId: workspace.id,
    });
    const now = yield* Clock.currentTimeMillis;
    return signed({
      ...choice,
      dispatch: "sessions",
      expiresAt: now + Duration.toMillis(PREVIEW_LIFETIME),
      items: plan.items,
      previewId: yield* nextCompactId("preview"),
      projectId: draft.projectId,
      refusals: plan.refusals,
      warnings: capacityWarnings(connection, plan.items.length, now),
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    });
  });

export type CreationReport = (
  outcomes: readonly CreationOutcome[],
) => Effect.Effect<void>;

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
   * Replays the items that have not settled, with the same command IDs and
   * request bodies, so the Node returns the original results instead of
   * creating new Sessions.
   */
  readonly retry: (
    preview: CreationPreview,
    outcomes: readonly CreationOutcome[],
    report: CreationReport,
  ) => Effect.Effect<readonly CreationOutcome[], CockpitError>;
};

const planOf = (preview: CreationPreview): SessionCreationPlan => ({
  items: preview.items,
  refusals: preview.refusals,
  session: sessionTemplate(preview),
  workspaceId: preview.workspaceId,
});

/**
 * The SDK runs the batch: create, start, wait until running, first turn.
 * Its progress callbacks pass through a queue to `report`, in order.
 */
type Batch = {
  readonly client: CockpitClient;
  readonly preview: CreationPreview;
  /** The outcomes of an earlier run, for a retry. */
  readonly previous?: readonly CreationOutcome[];
  readonly report: CreationReport;
};

const runBatch = ({
  client,
  preview,
  previous,
  report,
}: Batch): Effect.Effect<readonly CreationOutcome[], CockpitError> =>
  Effect.gen(function* () {
    const progress = yield* Queue.unbounded<
      readonly CreationOutcome[],
      Cause.Done
    >();
    const reporter = yield* Effect.forkChild(
      Stream.runForEach(Stream.fromQueue(progress), report),
    );
    const newId = yield* randomNewId;
    const outcomes = yield* Effect.tryPromise({
      catch: (error) => toCockpitError("session.create", error),
      try: (signal) =>
        createSessions(client, planOf(preview), {
          newId,
          onProgress: (next) => {
            Queue.offerUnsafe(progress, next);
          },
          ...(previous === undefined ? {} : { previous }),
          signal,
        }),
    }).pipe(Effect.ensuring(Queue.end(progress)));
    yield* Fiber.join(reporter);
    return outcomes;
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
      return yield* runBatch({ client, preview, report });
    });

/**
 * Single and bulk Session creation over the SDK's batch: a bounded preview
 * a person confirms once, then per-item outcomes and an exact retry.
 */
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
        return yield* runBatch({
          client,
          preview,
          previous: outcomes,
          report,
        });
      }),
  }));

export {
  MAX_SESSION_CREATION_TASKS as MAX_CREATION_BATCH,
  MAX_TURN_INPUT_BYTES as MAX_TASK_BYTES,
} from "@maiaos/sdk";

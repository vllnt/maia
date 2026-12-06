import type { DatabaseSync } from "node:sqlite";

import {
  type Approval,
  type ApprovalRespondParameters,
  type ApprovalShowResult,
  type BotConfirmationRequired,
  type CommandReceipt,
  commandReceiptSchema,
  type InboxConfirmation,
  type InboxItem,
  type InboxListParameters,
  type InboxListResult,
  type InboxPostParameters,
  type InboxPostResult,
  inboxPostResultSchema,
  type InboxRespondParameters,
  type InboxRespondResult,
  inboxRespondResultSchema,
  type InboxSettleParameters,
  type InboxSettleResult,
  inboxSettleResultSchema,
  type InboxShowResult,
  inboxShowResultSchema,
  type InboxSnoozeParameters,
  type InboxSnoozeResult,
  inboxSnoozeResultSchema,
  type LocalNodeRequestPayload,
} from "@maiaos/protocol";
import { Clock, Effect, Predicate, type Semaphore } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  getPersistedCommand,
  type PersistedCommandResult,
  withProposer,
  wrapStoreRead,
  wrapStoreWrite,
} from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import {
  type BotProposal,
  commitConfirmationDecision,
  type ConfirmationDecision,
  findConfirmationDecision,
  proposeBotChange,
  proposedRequest,
  readConfirmation,
  requireDecidable,
} from "./confirmation.js";
import { commitInboxPost } from "./post.js";
import {
  changeInboxItem,
  listInboxItems,
  readInboxItem,
  readInboxMarkdown,
  requireInboxItem,
} from "./store.js";

/** Runs a confirmed proposal as the person who confirmed it; the Node's own operator path. */
export type InboxProposalRunner = (
  request: LocalNodeRequestPayload,
) => Effect.Effect<unknown, NodeRuntimeError>;

/** The approvals a person answers through their inbox, as the approval service gives them. */
export type InboxApprovals = {
  readonly resolve: (
    actorId: string,
    parameters: ApprovalRespondParameters,
    method: "inbox.respond",
  ) => Effect.Effect<
    {
      readonly approval: Approval;
      readonly delivery: "duplicate" | "new";
      readonly receipt: CommandReceipt;
    },
    NodeRuntimeError
  >;
  readonly show: (
    approvalId: string,
  ) => Effect.Effect<ApprovalShowResult, NodeRuntimeError>;
};

/** One principal's inbox on this Node; every operation takes the principal that asks. */
export type InboxService = {
  readonly list: (
    actorId: string,
    parameters: InboxListParameters,
  ) => Effect.Effect<InboxListResult, NodeRuntimeError>;
  /** Posts a must-read text from a Session for the Node's person (MUSTREAD-1); `actorId` names the Session. */
  readonly post: (
    asker: { readonly actorId: string; readonly sessionId: string },
    parameters: InboxPostParameters,
  ) => Effect.Effect<InboxPostResult, NodeRuntimeError>;
  /** Stores a bot's proposal as a confirmation item for its person; nothing runs (B4). */
  readonly propose: (
    proposal: Omit<BotProposal, "now">,
  ) => Effect.Effect<BotConfirmationRequired, NodeRuntimeError>;
  /** `run` executes a proposal the person confirms; an approval needs none. */
  readonly respond: (
    actorId: string,
    parameters: InboxRespondParameters,
    run?: InboxProposalRunner,
  ) => Effect.Effect<InboxRespondResult, NodeRuntimeError>;
  readonly settle: (
    actorId: string,
    parameters: InboxSettleParameters,
  ) => Effect.Effect<InboxSettleResult, NodeRuntimeError>;
  readonly show: (
    actorId: string,
    itemId: string,
  ) => Effect.Effect<InboxShowResult, NodeRuntimeError>;
  readonly snooze: (
    actorId: string,
    parameters: InboxSnoozeParameters,
  ) => Effect.Effect<InboxSnoozeResult, NodeRuntimeError>;
};

export type InboxServiceInput = {
  readonly approvals: InboxApprovals;
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
};

const now = Effect.map(Clock.currentTimeMillis, (millis) =>
  new Date(millis).toISOString(),
);

const invalidResult = () =>
  makeNodeRuntimeError("internal_error", "The inbox result is invalid.");

const readItem = (input: InboxServiceInput, actorId: string, itemId: string) =>
  Effect.flatMap(now, (at) =>
    wrapStoreRead(() =>
      requireInboxItem(input.database, {
        itemId,
        now: at,
        principalId: actorId,
      }),
    ),
  );

/**
 * The approval a person can answer. A secret request has none by design: its
 * answer is the CLI set operation, so this refuses before it reads any answer.
 */
const answerableApprovalId = (
  item: InboxItem,
): Effect.Effect<string, NodeRuntimeError> => {
  if (item.kind === "secret_request")
    return Effect.fail(
      makeNodeRuntimeError(
        "secret_answer_refused",
        "A person sets a secret with the secret command, never with an inbox answer; the answer was not read.",
      ),
    );
  return item.approvalId === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          "This item holds no request to answer; settle it.",
        ),
      )
    : Effect.succeed(item.approvalId);
};

const parseResult = (value: unknown) =>
  Effect.try({
    catch: invalidResult,
    try: () => inboxRespondResultSchema.parse(value),
  });

/** One person's answer to one item, and how a confirmed proposal runs. */
type Responding = {
  readonly actorId: string;
  readonly input: InboxServiceInput;
  readonly parameters: InboxRespondParameters;
  readonly run?: InboxProposalRunner;
};

const answerApproval = (
  { actorId, input, parameters }: Responding,
  item: InboxItem,
) =>
  Effect.gen(function* () {
    const { itemId, ...decision } = parameters;
    const approvalId = yield* answerableApprovalId(item);
    const answer = yield* input.approvals.resolve(
      actorId,
      { ...decision, approvalId },
      "inbox.respond",
    );
    const settled = yield* readItem(input, actorId, itemId);
    return yield* parseResult({
      ...answer,
      commandId: decision.commandId,
      item: settled,
      method: "inbox.respond",
    });
  });

/** The receipt an operation's result carries, when it carries one. */
const receiptOf = (result: unknown): CommandReceipt | undefined => {
  if (!Predicate.hasProperty(result, "receipt")) return undefined;
  const parsed = commandReceiptSchema.safeParse(result.receipt);
  return parsed.success ? parsed.data : undefined;
};

/**
 * Runs the confirmed operation as the person and returns its receipt. A result
 * without one (`node.update.pause`) leaves it under the proposal's command ID,
 * which the Node minted for this proposal alone, so the receipt stored there is
 * the one this proposal ran.
 */
const runProposal = (
  database: DatabaseSync,
  confirmation: InboxConfirmation,
  run: InboxProposalRunner | undefined,
) =>
  Effect.gen(function* () {
    if (run === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node runs no confirmed proposal.",
        ),
      );
    const request = yield* Effect.try({
      catch: (error) =>
        error instanceof NodeRuntimeError ? error : invalidResult(),
      try: () => proposedRequest(confirmation),
    });
    const carried = receiptOf(yield* run(request));
    const { commandId } = confirmation.input;
    if (carried !== undefined || typeof commandId !== "string") return carried;
    const stored = yield* wrapStoreRead(() =>
      getPersistedCommand(database, commandId),
    );
    return stored === undefined
      ? undefined
      : commandReceiptFromPersisted(commandId, stored);
  });

/** The proposal and, once it ran, the receipt of the operation it ran. */
const readDecided = (database: DatabaseSync, itemId: string, at: string) => {
  const confirmation = readConfirmation(database, itemId, at);
  const executedId = confirmation?.input.commandId;
  const executed =
    confirmation?.resolution?.executedReceiptId === undefined ||
    typeof executedId !== "string"
      ? undefined
      : getPersistedCommand(database, executedId);
  return {
    confirmation,
    ...(executed === undefined || typeof executedId !== "string"
      ? {}
      : {
          executed: commandReceiptFromPersisted(
            executedId,
            withProposer(database, executed),
          ),
        }),
  };
};

/** The decision, its receipt and the operation's receipt, read back from storage. */
const decidedResult = (
  { actorId, input, parameters }: Responding,
  persisted: PersistedCommandResult,
) =>
  Effect.gen(function* () {
    const at = yield* now;
    const item = yield* readItem(input, actorId, parameters.itemId);
    const read = yield* wrapStoreRead(() =>
      readDecided(input.database, parameters.itemId, at),
    );
    return yield* parseResult({
      ...read,
      commandId: parameters.commandId,
      delivery: persisted.duplicate ? "duplicate" : "new",
      item,
      method: "inbox.respond",
      receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
    });
  });

/** Commits the decision in one write transaction, beside the receipt of what it ran. */
const commitDecision = (
  input: InboxServiceInput,
  decision: ConfirmationDecision,
  executed: CommandReceipt | undefined,
) =>
  wrapStoreWrite(input.semaphore, Effect.void, (recordedAt) =>
    inImmediateTransaction(input.database, () =>
      commitConfirmationDecision(input.database, {
        ...decision,
        ...(executed === undefined ? {} : { executed }),
        now: recordedAt,
      }),
    ),
  );

/**
 * A person's decision on a bot's proposal (B4). A replay returns the stored
 * decision and runs nothing. A confirmation runs the operation as the person
 * first, then commits the decision; a retry after a failed commit runs the
 * operation again under the same command ID, which replays its receipt.
 */
const decideProposal = (responding: Responding) =>
  Effect.gen(function* () {
    const { actorId, input, parameters, run } = responding;
    const decision = { actorId, now: yield* now, parameters };
    const replayed = yield* wrapStoreRead(() =>
      findConfirmationDecision(input.database, decision),
    );
    if (replayed !== undefined)
      return yield* decidedResult(responding, replayed);
    const confirmation = yield* wrapStoreRead(() =>
      requireDecidable(input.database, decision),
    );
    const executed =
      parameters.decision === "approve"
        ? yield* runProposal(input.database, confirmation, run)
        : undefined;
    const persisted = yield* commitDecision(input, decision, executed);
    return yield* decidedResult(responding, persisted);
  });

const respond =
  (input: InboxServiceInput): InboxService["respond"] =>
  (actorId, parameters, run) =>
    Effect.flatMap(readItem(input, actorId, parameters.itemId), (item) =>
      item.kind === "confirmation"
        ? decideProposal({
            actorId,
            input,
            parameters,
            ...(run === undefined ? {} : { run }),
          })
        : answerApproval({ actorId, input, parameters }, item),
    );

const propose =
  (input: InboxServiceInput): InboxService["propose"] =>
  (proposal) =>
    wrapStoreWrite(input.semaphore, Effect.void, (at) =>
      inImmediateTransaction(input.database, () =>
        proposeBotChange(input.database, { ...proposal, now: at }),
      ),
    );

/** The text a must-read item holds; no other kind holds one. */
const markdownOf = (input: InboxServiceInput, item: InboxItem) =>
  item.kind === "must_read"
    ? wrapStoreRead(() => readInboxMarkdown(input.database, item.itemId))
    : Effect.void;

const show =
  (input: InboxServiceInput): InboxService["show"] =>
  (actorId, itemId) =>
    Effect.gen(function* () {
      const item = yield* readItem(input, actorId, itemId);
      const shown =
        item.approvalId === undefined
          ? undefined
          : yield* input.approvals.show(item.approvalId);
      const at = yield* now;
      const confirmation =
        item.kind === "confirmation"
          ? yield* wrapStoreRead(() =>
              readConfirmation(input.database, itemId, at),
            )
          : undefined;
      const markdown = yield* markdownOf(input, item);
      return yield* Effect.try({
        catch: invalidResult,
        try: () =>
          inboxShowResultSchema.parse({
            ...(shown === undefined ? {} : { approval: shown.approval }),
            ...(confirmation === undefined ? {} : { confirmation }),
            item,
            ...(markdown === undefined ? {} : { markdown }),
            method: "inbox.show",
          }),
      });
    });

/** Settles or snoozes an item in one committed command, then checks the result against its schema. */
const changed =
  <TResult>(
    input: InboxServiceInput,
    method: "inbox.settle" | "inbox.snooze",
    parse: (value: unknown) => TResult,
  ) =>
  (
    actorId: string,
    parameters: InboxSettleParameters | InboxSnoozeParameters,
  ) =>
    wrapStoreWrite(input.semaphore, Effect.void, (at) =>
      changeInboxItem(input.database, { actorId, now: at, parameters }),
    ).pipe(
      Effect.flatMap(({ item, persisted }) =>
        Effect.try({
          catch: invalidResult,
          try: () =>
            parse({
              commandId: parameters.commandId,
              delivery: persisted.duplicate ? "duplicate" : "new",
              item,
              method,
              receipt: commandReceiptFromPersisted(
                parameters.commandId,
                persisted,
              ),
            }),
        }),
      ),
    );

const postResultOf = (
  commandId: string,
  item: InboxItem | undefined,
  persisted: PersistedCommandResult,
): InboxPostResult =>
  inboxPostResultSchema.parse({
    commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    item,
    method: "inbox.post",
    receipt: commandReceiptFromPersisted(commandId, persisted),
  });

/**
 * A Session's must-read post, committed once, then the item as it reads now:
 * a retry returns the same item, read or not.
 */
const post =
  (input: InboxServiceInput): InboxService["post"] =>
  ({ actorId, sessionId }, parameters) =>
    wrapStoreWrite(input.semaphore, Effect.void, (at) =>
      commitInboxPost(input.database, {
        actorId,
        now: at,
        parameters,
        sessionId,
      }),
    ).pipe(
      Effect.flatMap(({ itemId, persisted }) =>
        Effect.flatMap(now, (at) =>
          wrapStoreRead(() => readInboxItem(input.database, itemId, at)),
        ).pipe(
          Effect.flatMap((item) =>
            Effect.try({
              catch: invalidResult,
              try: () => postResultOf(parameters.commandId, item, persisted),
            }),
          ),
        ),
      ),
    );

/**
 * A principal's inbox over the Node database. Reads and changes are the
 * asking principal's own: an item of another principal is `resource_not_found`,
 * as an unknown item is. An answer is the approval's decision, committed once
 * with one `inbox.respond` receipt that settles the item with it.
 */
export const makeInboxService = (input: InboxServiceInput): InboxService => ({
  list: (actorId, parameters) =>
    Effect.flatMap(now, (at) =>
      wrapStoreRead(() => ({
        items: listInboxItems(input.database, {
          now: at,
          parameters,
          principalId: actorId,
        }),
        method: "inbox.list" as const,
      })),
    ),
  post: post(input),
  propose: propose(input),
  respond: respond(input),
  settle: changed<InboxSettleResult>(input, "inbox.settle", (value) =>
    inboxSettleResultSchema.parse(value),
  ),
  show: show(input),
  snooze: changed<InboxSnoozeResult>(input, "inbox.snooze", (value) =>
    inboxSnoozeResultSchema.parse(value),
  ),
});

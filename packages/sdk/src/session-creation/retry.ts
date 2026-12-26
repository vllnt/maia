import {
  type ReceiptGetResult,
  type Session,
  type Turn,
  turnSchema,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import { classifyClientError, type MaiaClientError } from "../request/index.js";

import type { Receipt } from "./successor.js";
import {
  type SessionCreationItem,
  type SessionCreationOutcome,
  type SessionCreationPlan,
  sessionCreationSettled,
} from "./tasks.js";

type Outcome = SessionCreationOutcome;

/** What the item's task looks like as the Node committed it, from this run's create. */
export type ItemSend = {
  readonly actorId: string;
  readonly commandId: string;
  readonly sessionId: string;
  readonly task: string;
};

/** The item's task as the Node commits it: the create's actor, the send's command, the created Session. */
export const itemSendOf = (
  created: { readonly receipt: Receipt; readonly session: Session },
  item: SessionCreationItem & { readonly task: string },
): ItemSend => ({
  actorId: created.receipt.actorId,
  commandId: item.commands.send,
  sessionId: created.session.id,
  task: item.task,
});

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

/** The receipt and turn of a send an earlier run committed. */
export type FoundSend = { readonly receipt: Receipt; readonly turnId: string };

/** The item's outcome settled on the send an earlier run committed, with the task it recovered. */
export const recoveredOutcome = (
  outcome: Outcome,
  task: string,
  found: FoundSend,
): Outcome => ({
  ...outcome,
  receipts: { ...outcome.receipts, send: found.receipt },
  recoveredTask: task,
  stage: "sent",
  turnId: found.turnId,
});

/**
 * The earlier send of the item's task, as the Node's receipt of the send's
 * command records it, or none when the record is not this item's task.
 */
export const findItemSend = <TError>(
  getReceipt: (parameters: {
    readonly commandId: string;
  }) => Effect.Effect<ReceiptGetResult, TError>,
  expected: ItemSend,
): Effect.Effect<FoundSend | undefined, MaiaClientError | TError> =>
  Effect.map(
    sendRecordOrNone(getReceipt({ commandId: expected.commandId })),
    (record) => {
      const turn = itemTurn(record, expected);
      return record === undefined || turn === undefined
        ? undefined
        : { receipt: record.receipt, turnId: turn.id };
    },
  );

const pending = (item: SessionCreationItem): Outcome => ({
  index: item.index,
  receipts: {},
  sent: {},
  stage: "pending",
});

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
export const startingOutcomes = (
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

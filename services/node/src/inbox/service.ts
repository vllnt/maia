import type { DatabaseSync } from "node:sqlite";

import {
  type ApprovalRespondParameters,
  type ApprovalShowResult,
  type CommandReceipt,
  type InboxListParameters,
  type InboxListResult,
  type InboxRespondParameters,
  type InboxRespondResult,
  inboxRespondResultSchema,
  type InboxSettleParameters,
  type InboxSettleResult,
  inboxSettleResultSchema,
  type InboxShowResult,
  type InboxSnoozeParameters,
  type InboxSnoozeResult,
  inboxSnoozeResultSchema,
} from "@maiaos/protocol";
import { Clock, Effect, type Semaphore } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";

import { changeInboxItem, listInboxItems, requireInboxItem } from "./store.js";

/** The approvals a person answers through their inbox, as the approval service gives them. */
export type InboxApprovals = {
  readonly resolve: (
    actorId: string,
    parameters: ApprovalRespondParameters,
    method: "inbox.respond",
  ) => Effect.Effect<
    {
      readonly approval: InboxRespondResult["approval"];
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
  readonly respond: (
    actorId: string,
    parameters: InboxRespondParameters,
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

const respond =
  (input: InboxServiceInput): InboxService["respond"] =>
  (actorId, { itemId, ...decision }) =>
    Effect.gen(function* () {
      const item = yield* readItem(input, actorId, itemId);
      if (item.approvalId === undefined)
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "frame_invalid",
            "This item holds no request to answer; settle it.",
          ),
        );
      const answer = yield* input.approvals.resolve(
        actorId,
        { ...decision, approvalId: item.approvalId },
        "inbox.respond",
      );
      const settled = yield* readItem(input, actorId, itemId);
      return yield* Effect.try({
        catch: invalidResult,
        try: () =>
          inboxRespondResultSchema.parse({
            ...answer,
            commandId: decision.commandId,
            item: settled,
            method: "inbox.respond",
          }),
      });
    });

const show =
  (input: InboxServiceInput): InboxService["show"] =>
  (actorId, itemId) =>
    Effect.gen(function* () {
      const item = yield* readItem(input, actorId, itemId);
      const shown =
        item.approvalId === undefined
          ? undefined
          : yield* input.approvals.show(item.approvalId);
      return yield* Effect.try({
        catch: invalidResult,
        try: () => ({
          ...(shown === undefined ? {} : { approval: shown.approval }),
          item,
          method: "inbox.show" as const,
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
  respond: respond(input),
  settle: changed<InboxSettleResult>(input, "inbox.settle", (value) =>
    inboxSettleResultSchema.parse(value),
  ),
  show: show(input),
  snooze: changed<InboxSnoozeResult>(input, "inbox.snooze", (value) =>
    inboxSnoozeResultSchema.parse(value),
  ),
});

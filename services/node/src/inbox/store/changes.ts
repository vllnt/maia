import {
  type InboxItem,
  inboxItemSchema,
  type InboxListParameters,
  type InboxSettleParameters,
  type InboxSnoozeParameters,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { PersistedCommandResult } from "../../storage/journal/index.js";

import { hash } from "./items.js";

/** The rows each state selects; a snooze that has run out counts as `open`. */
export const STATE_FILTERS = {
  open: {
    sql: "(i.state = 'open' OR (i.state = 'snoozed' AND i.snoozed_until <= ?))",
    timed: true,
  },
  settled: { sql: "i.state = 'settled'", timed: false },
  snoozed: {
    sql: "(i.state = 'snoozed' AND i.snoozed_until > ?)",
    timed: true,
  },
} as const;

/** One principal's ask for a page of their items, at the time of the ask. */
export type InboxListing = {
  readonly now: string;
  readonly parameters: InboxListParameters;
  readonly principalId: string;
};

export type Change = {
  readonly actorId: string;
  readonly now: string;
  readonly parameters: InboxSettleParameters | InboxSnoozeParameters;
};

const isSnooze = (
  parameters: Change["parameters"],
): parameters is InboxSnoozeParameters => "until" in parameters;

/** What a change would leave: the item at the next revision. */
export const changedItem = (
  current: InboxItem,
  { now, parameters }: Change,
): InboxItem => {
  const { snoozedUntil: _until, ...rest } = current;
  return inboxItemSchema.parse({
    ...rest,
    revision: String(BigInt(current.revision) + 1n),
    ...(isSnooze(parameters)
      ? { snoozedUntil: parameters.until, state: "snoozed" }
      : { state: "settled" }),
    updatedAt: now,
  });
};

/** An item still to change, as the person read it, in a state the change allows. */
export const requireChangeable = (
  current: InboxItem,
  { now, parameters }: Change,
): void => {
  if (current.state === "settled")
    throw makeNodeRuntimeError(
      "approval_closed",
      "The inbox item is already settled.",
    );
  if (current.revision !== parameters.expectedRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The inbox item changed since you read it; show it again.",
      true,
    );
  if (isSnooze(parameters) && parameters.until <= now)
    throw makeNodeRuntimeError(
      "frame_invalid",
      "Snooze until a time that has not passed.",
    );
  if (
    !isSnooze(parameters) &&
    (current.approvalId !== undefined || current.kind === "confirmation")
  )
    throw makeNodeRuntimeError(
      "frame_invalid",
      "A request settles when it is answered: answer it, or snooze it.",
    );
};

export type InboxChange = {
  readonly item: InboxItem;
  readonly persisted: PersistedCommandResult;
};

export const changeCommand = ({ actorId, parameters }: Change) => ({
  actorId,
  commandId: parameters.commandId,
  method: isSnooze(parameters) ? "inbox.snooze" : "inbox.settle",
  requestDigest: hash([
    parameters.itemId,
    parameters.expectedRevision,
    isSnooze(parameters) ? parameters.until : undefined,
  ]),
});

const storedJson = Schema.fromJsonString(Schema.Unknown);

export const parsedResult = (persisted: PersistedCommandResult): InboxItem => {
  try {
    return inboxItemSchema.parse(
      Schema.decodeUnknownSync(storedJson)(persisted.resultJson),
    );
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The stored inbox receipt is invalid.",
    );
  }
};

export type Commit = {
  readonly command: ReturnType<typeof changeCommand>;
  readonly current: InboxItem;
  readonly item: InboxItem;
  readonly now: string;
};

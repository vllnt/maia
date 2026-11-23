import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Option } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  type GoalMutationRequest,
  type GoalResult,
  type GoalStoreContext,
  SESSION_GOAL_AGGREGATE,
} from "./contract.js";
import {
  goalDigest,
  type GoalRecord,
  readGoalRecord,
  requireGoalSession,
  requireSession,
} from "./records.js";

/** What one change writes: the row, the event and the small result the receipt keeps. */
type Prepared = {
  readonly apply: () => void;
  readonly eventPayload: Readonly<Record<string, unknown>>;
  readonly expectedRevision: bigint;
  /** The digest and revision. The journal caps a result at 64 KiB and a goal may be longer. */
  readonly result: Readonly<Record<string, string>>;
};

type Input<TMethod extends GoalMutationRequest["method"]> = Extract<
  GoalMutationRequest,
  { readonly method: TMethod }
>["parameters"];

/** The fields that name each change. The text counts, so the same command id with other text conflicts. */
const IDENTITY_FIELDS = {
  ["goal.clear"]: ["sessionId", "expectedRevision"],
  ["goal.set"]: ["sessionId", "text"],
  ["goal.update"]: ["sessionId", "text", "expectedRevision"],
} as const satisfies Record<GoalMutationRequest["method"], readonly string[]>;

const canonicalInput = (request: GoalMutationRequest): readonly unknown[] => {
  const parameters: Readonly<Record<string, unknown>> = request.parameters;
  return [
    request.parameters.commandId,
    ...IDENTITY_FIELDS[request.method].map((field) => parameters[field]),
  ];
};

export const goalCommandIdentity = (
  actorId: string,
  request: GoalMutationRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.goal/command/v1",
        actorId,
        request.method,
        canonicalInput(request),
      ]),
    )
    .digest("hex"),
});

const stale = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Session goal changed since the expected revision.",
    true,
  );

const noGoal = () =>
  makeNodeRuntimeError("resource_not_found", "The Session has no goal.");

const nextRevision = (record?: GoalRecord): string =>
  (BigInt(record?.revision ?? "0") + 1n).toString();

/** The active goal at the revision the caller expects; a cleared or missing goal has nothing to change. */
const requireActive = (
  context: GoalStoreContext,
  parameters: { readonly expectedRevision: string; readonly sessionId: string },
): GoalRecord => {
  const record = readGoalRecord(context.database, parameters.sessionId);
  if (record?.goal === undefined) throw noGoal();
  if (record.revision !== parameters.expectedRevision) throw stale();
  return record;
};

const insertGoal = (
  database: DatabaseSync,
  values: {
    readonly digest: string;
    readonly now: string;
    readonly sessionId: string;
    readonly text: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO session_goals(session_id, revision, text, digest, set_at, updated_at)
       VALUES (?, 1, ?, ?, ?, ?)`,
    )
    .run(values.sessionId, values.text, values.digest, values.now, values.now);
};

const requireChanged = (changed: { readonly changes: bigint | number }) => {
  if (changed.changes !== 1) throw stale();
};

/** One compare-and-set on the revision; a row another change moved matches nothing. */
const replaceGoal = (
  database: DatabaseSync,
  values: {
    readonly digest: string;
    readonly expectedRevision: string;
    readonly now: string;
    readonly sessionId: string;
    readonly text: string;
  },
): void => {
  requireChanged(
    database
      .prepare(
        `UPDATE session_goals SET revision = revision + 1, text = ?, digest = ?,
           set_at = ?, updated_at = ?
         WHERE session_id = ? AND revision = ?`,
      )
      .run(
        values.text,
        values.digest,
        values.now,
        values.now,
        values.sessionId,
        Number(values.expectedRevision),
      ),
  );
};

/** The same compare-and-set, leaving the row with no text and the revision moved on. */
const emptyGoal = (
  database: DatabaseSync,
  values: {
    readonly expectedRevision: string;
    readonly now: string;
    readonly sessionId: string;
  },
): void => {
  requireChanged(
    database
      .prepare(
        `UPDATE session_goals SET revision = revision + 1, text = NULL, digest = NULL,
           set_at = NULL, updated_at = ?
         WHERE session_id = ? AND revision = ?`,
      )
      .run(values.now, values.sessionId, Number(values.expectedRevision)),
  );
};

const alreadySet = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Session already has a goal; use goal update.",
  );

/** What a change of this kind leaves behind: its event, its receipt result and the revision it expects. */
const prepared = (input: {
  readonly apply: () => void;
  readonly change: "cleared" | "set" | "updated";
  readonly digest?: string;
  readonly previous?: GoalRecord;
  readonly sessionId: string;
}): Prepared => {
  const revision = nextRevision(input.previous);
  return {
    apply: input.apply,
    eventPayload: {
      change: input.change,
      digest: Option.getOrNull(Option.fromUndefinedOr(input.digest)),
      previousRevision: Option.getOrNull(
        Option.fromUndefinedOr(input.previous?.revision),
      ),
      revision,
      sessionId: input.sessionId,
    },
    expectedRevision: BigInt(input.previous?.revision ?? "0"),
    result:
      input.digest === undefined
        ? { revision }
        : { digest: input.digest, revision },
  };
};

const prepareSet = (
  context: GoalStoreContext,
  input: Input<"goal.set">,
): Prepared => {
  requireGoalSession(context.database, input.sessionId);
  const record = readGoalRecord(context.database, input.sessionId);
  if (record?.goal !== undefined) throw alreadySet();
  const digest = goalDigest(input.text);
  const values = {
    digest,
    now: context.now,
    sessionId: input.sessionId,
    text: input.text,
  };
  return prepared({
    apply: () => {
      if (record === undefined) insertGoal(context.database, values);
      else
        replaceGoal(context.database, {
          ...values,
          expectedRevision: record.revision,
        });
    },
    change: "set",
    digest,
    previous: record,
    sessionId: input.sessionId,
  });
};

const prepareUpdate = (
  context: GoalStoreContext,
  input: Input<"goal.update">,
): Prepared => {
  requireGoalSession(context.database, input.sessionId);
  const current = requireActive(context, input);
  const digest = goalDigest(input.text);
  return prepared({
    apply: () => {
      replaceGoal(context.database, {
        digest,
        expectedRevision: current.revision,
        now: context.now,
        sessionId: input.sessionId,
        text: input.text,
      });
    },
    change: "updated",
    digest,
    previous: current,
    sessionId: input.sessionId,
  });
};

const prepareClear = (
  context: GoalStoreContext,
  input: Input<"goal.clear">,
): Prepared => {
  requireSession(context.database, input.sessionId);
  const current = requireActive(context, input);
  return prepared({
    apply: () => {
      emptyGoal(context.database, {
        expectedRevision: current.revision,
        now: context.now,
        sessionId: input.sessionId,
      });
    },
    change: "cleared",
    previous: current,
    sessionId: input.sessionId,
  });
};

const prepare = (
  context: GoalStoreContext,
  request: GoalMutationRequest,
): Prepared => {
  switch (request.method) {
    case "goal.clear":
      return prepareClear(context, request.parameters);
    case "goal.set":
      return prepareSet(context, request.parameters);
    case "goal.update":
      return prepareUpdate(context, request.parameters);
  }
};

const journalInput = (
  identity: ReturnType<typeof goalCommandIdentity>,
  sessionId: string,
  prepared: Prepared,
): PersistedCommand => ({
  ...identity,
  aggregateId: sessionId,
  aggregateType: SESSION_GOAL_AGGREGATE,
  eventPayloadJson: JSON.stringify(prepared.eventPayload),
  eventType: "goal.changed",
  expectedRevision: prepared.expectedRevision,
  resultJson: JSON.stringify(prepared.result),
  targetId: sessionId,
  targetType: SESSION_GOAL_AGGREGATE,
});

/**
 * The goal a set or an update left, read back from its row: the receipt holds
 * no text. A goal that changed again since the command no longer matches its
 * receipt, and the reply says so rather than show text the command did not write.
 */
const goalOfReceipt = (
  context: GoalStoreContext,
  sessionId: string,
  persisted: PersistedCommandResult,
) => {
  const goal = readGoalRecord(context.database, sessionId)?.goal;
  if (goal?.revision !== persisted.aggregateRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session goal changed after this command; read it with goal show.",
    );
  return goal;
};

const commonOf = (
  request: GoalMutationRequest,
  persisted: PersistedCommandResult,
) => {
  return {
    commandId: request.parameters.commandId,
    delivery: persisted.duplicate ? ("duplicate" as const) : ("new" as const),
    receipt: commandReceiptFromPersisted(
      request.parameters.commandId,
      persisted,
    ),
  };
};

const resultFromCommand = (
  context: GoalStoreContext,
  request: GoalMutationRequest,
  persisted: PersistedCommandResult,
): GoalResult => {
  const common = commonOf(request, persisted);
  if (request.method === "goal.clear")
    return {
      ...common,
      expectedRevision: request.parameters.expectedRevision,
      method: request.method,
      revision: persisted.aggregateRevision,
      sessionId: request.parameters.sessionId,
    };
  const goal = goalOfReceipt(context, request.parameters.sessionId, persisted);
  return request.method === "goal.set"
    ? { ...common, goal, method: request.method }
    : {
        ...common,
        expectedRevision: request.parameters.expectedRevision,
        goal,
        method: request.method,
      };
};

/**
 * Journals one goal change with its receipt and its `goal.changed` event in a
 * single transaction, at the revision the caller expects. It never touches
 * the Session row, its turns or its history. A command id already used
 * returns its first receipt.
 */
export const mutateGoal = (
  context: GoalStoreContext,
  request: GoalMutationRequest,
): GoalResult => {
  const identity = goalCommandIdentity(context.actorId, request);
  const existing = findPersistedCommand(context.database, identity);
  if (existing !== undefined)
    return resultFromCommand(context, request, existing);
  const prepared = prepare(context, request);
  return resultFromCommand(
    context,
    request,
    commitCommandWithMutation({
      database: context.database,
      input: journalInput(identity, request.parameters.sessionId, prepared),
      mutate: prepared.apply,
      recordedAt: context.now,
    }),
  );
};

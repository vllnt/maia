import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  MAX_PAUSE_TURNS,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  PREVIEW_TTL_MS,
  previewProofBinding,
} from "../../session/preview-proof/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  type GoalPauseRequest,
  type GoalResult,
  type GoalStoreContext,
  SESSION_GOAL_AGGREGATE,
} from "../records/index.js";
import { isPerson, SESSION_TREE_SQL } from "../records/index.js";
import { readGoalRecord, requireSession } from "../records/index.js";

import { goalOfReceipt, requireMove } from "./mutations.js";

type Input<TMethod extends GoalPauseRequest["method"]> = Extract<
  GoalPauseRequest,
  { readonly method: TMethod }
>["parameters"];
type PauseTurn = { readonly sessionId: string; readonly turnId: string };

const CONFIRM_METHOD = "session.pause.confirm";

/** The turns a pause stops: every open one of the Session and its subtree, oldest first. */
const OPEN_TURNS = `${SESSION_TREE_SQL}
  SELECT t.session_id AS sessionId, t.turn_id AS turnId FROM session_turns t
    JOIN tree ON tree.session_id = t.session_id
  WHERE t.state IN ('queued', 'dispatching', 'running')
  ORDER BY t.created_at, t.turn_id LIMIT ?`;
const decodeTurns = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ sessionId: Schema.String, turnId: Schema.String }),
  ),
);

/** The open turns, bounded: a pause that would stop more than it can name fails closed. */
const readOpenTurns = (
  database: DatabaseSync,
  sessionId: string,
): readonly PauseTurn[] => {
  const turns = decodeTurns(
    database.prepare(OPEN_TURNS).all(sessionId, MAX_PAUSE_TURNS + 1),
  );
  if (turns.length > MAX_PAUSE_TURNS)
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The Session and its subtree hold more than ${String(MAX_PAUSE_TURNS)} open turns; stop some of them, then pause.`,
    );
  return turns;
};

const personOnly = () =>
  makeNodeRuntimeError(
    SESSION_ROLE_DENIED_ERROR_CODE,
    "Only a person pauses a Session's goal and its agents.",
  );

const noMatch = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The pause confirmation no longer matches its preview or has expired.",
  );

const stale = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Session goal changed since the expected revision.",
    true,
  );

/** The goal at the revision the person read, in a state a pause may leave. */
const requirePausable = (
  context: GoalStoreContext,
  input: Input<"session.pause.preview">,
) => {
  if (!isPerson(context)) throw personOnly();
  requireSession(context.database, input.sessionId);
  const record = readGoalRecord(context.database, input.sessionId);
  if (record?.goal === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Session has no goal.",
    );
  if (record.revision !== input.expectedRevision) throw stale();
  requireMove(record.goal, "paused");
  return record.goal;
};

/** What a preview binds and its confirmation repeats: the actor, the command, the goal revision and the turns it stops. */
const pauseDigest = (
  actorId: string,
  input: Input<"session.pause.preview">,
  turns: readonly PauseTurn[],
): string =>
  hash(
    canonicalJson({
      actorId,
      commandId: input.commandId,
      expectedRevision: input.expectedRevision,
      method: CONFIRM_METHOD,
      sessionId: input.sessionId,
      turns,
    }),
  );

/** The goal and the open turns a confirmation would pause and interrupt; nothing persists until it. */
export const previewPause = (
  context: GoalStoreContext,
  input: Input<"session.pause.preview">,
): GoalResult => {
  const goal = requirePausable(context, input);
  const turns = readOpenTurns(context.database, input.sessionId);
  const validUntil = new Date(
    Date.parse(context.now) + PREVIEW_TTL_MS,
  ).toISOString();
  const inputDigest = pauseDigest(context.actorId, input, turns);
  return {
    ...input,
    goal,
    inputDigest,
    method: "session.pause.preview",
    proof: context.previewProofs.seal(
      previewProofBinding(inputDigest, validUntil),
    ),
    turns,
    validUntil,
  };
};

const identityOf = (
  actorId: string,
  input: Input<"session.pause.confirm">,
) => ({
  actorId,
  commandId: input.commandId,
  method: CONFIRM_METHOD,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.session-pause/command/v1",
        actorId,
        input.commandId,
        input.sessionId,
        input.expectedRevision,
        input.inputDigest,
      ]),
    )
    .digest("hex"),
});

const storedSchema = Schema.fromJsonString(
  Schema.Struct({
    revision: Schema.String,
    turns: Schema.Array(
      Schema.Struct({ sessionId: Schema.String, turnId: Schema.String }),
    ),
  }),
);
const decodeStored = Schema.decodeUnknownSync(storedSchema);

/** The receipt and the turns its first confirmation stopped, read back so a replay answers as that one did. */
const resultOf = (
  context: GoalStoreContext,
  input: Input<"session.pause.confirm">,
  persisted: PersistedCommandResult,
): GoalResult => ({
  commandId: input.commandId,
  delivery: persisted.duplicate ? "duplicate" : "new",
  expectedRevision: input.expectedRevision,
  goal: goalOfReceipt(context, input.sessionId, persisted),
  interrupted: decodeStored(persisted.resultJson).turns,
  method: CONFIRM_METHOD,
  receipt: commandReceiptFromPersisted(input.commandId, persisted),
});

/** One compare-and-set: the goal pauses with the confirmation's marker, one revision on. */
const markPaused = (
  context: GoalStoreContext,
  input: Input<"session.pause.confirm">,
): void => {
  const changed = context.database
    .prepare(
      `UPDATE session_goals SET revision = revision + 1, state = 'paused',
         paused_by = ?, updated_at = ?
       WHERE session_id = ? AND revision = ?`,
    )
    .run(
      input.commandId,
      context.now,
      input.sessionId,
      Number(input.expectedRevision),
    );
  if (changed.changes !== 1) throw stale();
};

/** The `goal.changed` a pause journals: a transition to paused, as ids and kinds alone. */
const pausedEvent = (
  input: Input<"session.pause.confirm">,
  digest: string,
  revision: string,
): string =>
  JSON.stringify({
    change: "transitioned",
    digest,
    previousRevision: input.expectedRevision,
    revision,
    sessionId: input.sessionId,
    state: "paused",
  });

/** The pause, its receipt and a `goal.changed` transition in one transaction, at the expected revision. */
const commitPause = (
  context: GoalStoreContext,
  input: Input<"session.pause.confirm">,
  paused: { readonly digest: string; readonly turns: readonly PauseTurn[] },
): PersistedCommandResult => {
  const revision = (BigInt(input.expectedRevision) + 1n).toString();
  return commitCommandWithMutation({
    database: context.database,
    input: {
      ...identityOf(context.actorId, input),
      aggregateId: input.sessionId,
      aggregateType: SESSION_GOAL_AGGREGATE,
      eventPayloadJson: pausedEvent(input, paused.digest, revision),
      eventType: "goal.changed",
      expectedRevision: BigInt(input.expectedRevision),
      resultJson: JSON.stringify({ revision, turns: paused.turns }),
      targetId: input.sessionId,
      targetType: SESSION_GOAL_AGGREGATE,
    },
    mutate: () => {
      markPaused(context, input);
    },
    recordedAt: context.now,
  });
};

/**
 * Pauses the goal once a person confirmed the preview that this Node minted,
 * within its expiry, for the same goal revision and the same open turns. A
 * command ID already used returns its first receipt, even after the preview
 * expired. The turns' interrupts run after the commit; see `pendingPauseInterrupts`.
 */
export const confirmPause = (
  context: GoalStoreContext,
  input: Input<"session.pause.confirm">,
): GoalResult => {
  if (!isPerson(context)) throw personOnly();
  const existing = findPersistedCommand(
    context.database,
    identityOf(context.actorId, input),
  );
  if (existing !== undefined) return resultOf(context, input, existing);
  const goal = requirePausable(context, input);
  const turns = readOpenTurns(context.database, input.sessionId);
  const minted = context.previewProofs.matches(
    previewProofBinding(input.inputDigest, input.validUntil),
    input.proof,
  );
  if (
    input.inputDigest !== pauseDigest(context.actorId, input, turns) ||
    !minted ||
    Date.parse(context.now) >= Date.parse(input.validUntil)
  )
    throw noMatch();
  return resultOf(
    context,
    input,
    commitPause(context, input, { digest: goal.digest, turns }),
  );
};

/** The interrupt a pause derives for its `index`-th turn; a retry derives the same one. */
export const pauseInterruptCommandId = (commandId: string, index: number) =>
  `${commandId}.pause.${String(index + 1)}`;

const PENDING = `SELECT 1 AS pending FROM session_turns t
  WHERE t.turn_id = ? AND t.state IN ('queued', 'dispatching', 'running')
    AND NOT EXISTS (SELECT 1 FROM turn_interrupts WHERE command_id = ?)`;

/**
 * The interrupts a confirmed pause still owes: each turn it named that is
 * still open and has no interrupt under its derived command ID. A retry after
 * every interrupt ran owes none, so it interrupts nothing twice.
 */
export const pendingPauseInterrupts = (
  database: DatabaseSync,
  input: { readonly commandId: string; readonly turns: readonly PauseTurn[] },
): readonly { readonly commandId: string; readonly turnId: string }[] =>
  input.turns.flatMap(({ turnId }, index) => {
    const commandId = pauseInterruptCommandId(input.commandId, index);
    return database.prepare(PENDING).get(turnId, commandId) === undefined
      ? []
      : [{ commandId, turnId }];
  });

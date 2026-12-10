import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { BOARD_TASK_AGGREGATE_TYPE, type BoardActor } from "@maiaos/protocol";
import { Schema } from "effect";

import { appendDerivedEvent } from "../../storage/journal/index.js";
import {
  appendActivity,
  CLEAR_CLAIM,
  parseActor,
  readyDependents,
} from "../index.js";

/**
 * What moves a delegated task without a request (TASK-FLOW-1): its Session
 * linked a pull request, that pull request merged or closed, or the
 * Session's goal ended. `key` names the source event, so a re-poll or a
 * retry applies it once.
 */
export type BoardSignal =
  | { readonly key: string; readonly kind: "goal.blocked" }
  | {
      readonly key: string;
      readonly kind: "goal.done";
      /** What the done goal produced, as the goal module states it. */
      readonly result: string;
    }
  | {
      readonly key: string;
      readonly kind: "pull_request.closed" | "pull_request.merged";
      readonly url: string;
    }
  | { readonly kind: "pull_request.linked"; readonly url: string };

type Settled = Exclude<BoardSignal, { readonly kind: "pull_request.linked" }>;

type Link = {
  readonly kind: "pull_request" | "session";
  readonly target: string;
};

/** A deterministic suffix: the same domain and parts always give the same 32 hex characters. */
const digestOf = (domain: string, ...parts: readonly string[]): string =>
  createHash("sha256")
    .update([domain, ...parts].join("\n"))
    .digest("hex")
    .slice(0, 32);

const INSERT_REPLY = `INSERT INTO board_messages(message_id, thread_id, author,
    body, labels, links, created_at)
  VALUES (?, ?, ?, ?, '[]', ?, ?) ON CONFLICT(message_id) DO NOTHING`;

/**
 * A reply on the task's thread that links `link`, with an id `key` derives,
 * so the same event adds it once. Returns whether it added the reply.
 */
export const appendLinkReply = (
  database: DatabaseSync,
  reply: {
    readonly at: string;
    readonly author: BoardActor;
    readonly key: string;
    readonly link: Link;
    readonly taskId: string;
    readonly text: string;
  },
): boolean =>
  database
    .prepare(INSERT_REPLY)
    .run(
      `message_${digestOf("maia.board/link/v1", reply.taskId, reply.key)}`,
      reply.taskId,
      JSON.stringify(reply.author),
      reply.text,
      JSON.stringify([reply.link]),
      reply.at,
    ).changes > 0;

const heldSchema = Schema.Struct({
  claimant: Schema.String,
  ended: Schema.Number,
  revision: Schema.Number,
  state: Schema.Literals(["claimed", "in_review"]),
  taskId: Schema.String,
});
type Held = typeof heldSchema.Type;

/** The tasks a Session holds by a claim with no lease: the ones a delegation made. */
const HELD = `SELECT thread_id AS taskId, state, revision, claimant,
    claimant_session_ended AS ended
  FROM board_tasks
  WHERE claimant_session_id = ? AND lease_expires_at IS NULL
    AND state IN ('claimed', 'in_review')`;

/** The thread links the pull request: the linked signal's reply named it. */
const LINKS_PULL_REQUEST = `SELECT 1 AS linked
  FROM board_messages m, json_each(m.links) l
  WHERE m.thread_id = ? AND json_extract(l.value, '$.kind') = 'pull_request'
    AND json_extract(l.value, '$.target') = ? LIMIT 1`;

const APPLIED = `SELECT 1 AS applied FROM board_task_activity
  WHERE task_id = ? AND command_id = ? LIMIT 1`;

/** A move: the state it lands in, its columns, its activity kind and the outcome a completion keeps. */
type Move = {
  readonly assignments: string;
  readonly kind: "completed" | "updated";
  readonly outcome?: string;
  readonly state: "blocked" | "claimed" | "completed" | "in_review";
};

const BLOCKED: Move = {
  assignments: `state = 'blocked', ${CLEAR_CLAIM}`,
  kind: "updated",
  state: "blocked",
};
const CLAIMED: Move = {
  assignments: "state = 'claimed'",
  kind: "updated",
  state: "claimed",
};
const REVIEW: Move = {
  assignments: "state = 'in_review'",
  kind: "updated",
  state: "in_review",
};
const completed = (outcome: string): Move => ({
  assignments: `state = 'completed', outcome = :outcome, ${CLEAR_CLAIM}`,
  kind: "completed",
  outcome,
  state: "completed",
});

const linksPullRequest = (
  database: DatabaseSync,
  taskId: string,
  url: string,
): boolean =>
  database.prepare(LINKS_PULL_REQUEST).get(taskId, url) !== undefined;

/**
 * Where a signal moves one held task, if anywhere. A merge completes a
 * task in review on that pull request; a close returns it to its live
 * Session, else blocks it. A done goal completes a task no open pull
 * request holds in review; a failed or spent goal blocks it.
 */
const moveOf = (
  database: DatabaseSync,
  held: Held,
  signal: Settled,
): Move | undefined => {
  if (signal.kind === "goal.blocked") return BLOCKED;
  if (signal.kind === "goal.done")
    return held.state === "claimed" ? completed(signal.result) : undefined;
  if (
    held.state !== "in_review" ||
    !linksPullRequest(database, held.taskId, signal.url)
  )
    return undefined;
  if (signal.kind === "pull_request.merged")
    return completed(`pr:${signal.url}`);
  return held.ended === 0 ? CLAIMED : BLOCKED;
};

type MoveInput = Move & { readonly at: string; readonly commandId: string };

/** The task's row one revision on, at the revision the signal read. */
const writeMove = (
  database: DatabaseSync,
  held: Held,
  move: MoveInput,
): void => {
  database
    .prepare(
      `UPDATE board_tasks SET ${move.assignments}, revision = :revision,
         updated_at = :at
       WHERE thread_id = :taskId AND revision = :previous`,
    )
    .run({
      at: move.at,
      ...(move.outcome === undefined ? {} : { outcome: move.outcome }),
      previous: held.revision,
      revision: held.revision + 1,
      taskId: held.taskId,
    });
};

/** The move's event. A Node signal keeps no receipt, so its events name no command. */
const appendMoveEvent = (
  database: DatabaseSync,
  move: MoveInput & { readonly actor: BoardActor; readonly taskId: string },
  revision: number,
): void => {
  const { actor, at, kind, state, taskId } = move;
  appendDerivedEvent(database, {
    aggregateId: taskId,
    aggregateType: BOARD_TASK_AGGREGATE_TYPE,
    kind: `board.task.${kind}`,
    payloadJson: JSON.stringify({
      actor,
      revision: String(revision),
      state,
      taskId,
    }),
    recordedAt: at,
  });
};

/** Writes the move with a Node activity entry in the claimant's name, its event, and the tasks its completion readies. */
const applyMove = (
  database: DatabaseSync,
  held: Held,
  move: MoveInput,
): void => {
  writeMove(database, held, move);
  const revision = held.revision + 1;
  const actor = parseActor(held.claimant);
  const { at, commandId, kind } = move;
  const { taskId } = held;
  appendActivity(database, {
    actor,
    at,
    commandId,
    ...(kind === "updated" ? { fields: ["state"] } : {}),
    kind,
    origin: "node",
    revision,
    taskId,
  });
  appendMoveEvent(database, { ...move, actor, taskId }, revision);
  if (kind === "completed")
    readyDependents(database, {
      actor,
      commandId,
      now: at,
      receipted: false,
      taskId,
    });
};

/** The command ID a signal's move records, a protocol identifier its source event derives. */
const signalCommandId = (kind: BoardSignal["kind"], key: string): string =>
  `board_signal_${digestOf("maia.board/signal/v1", kind, key)}`;

/** A linked pull request adds its reply once, and the first link puts a claimed task in review. */
const applyLinked = (
  database: DatabaseSync,
  held: Held,
  input: { readonly at: string; readonly url: string },
): void => {
  const { at, url } = input;
  const added = appendLinkReply(database, {
    at,
    author: parseActor(held.claimant),
    key: `pr:${url}`,
    link: { kind: "pull_request", target: url },
    taskId: held.taskId,
    text: `Opened ${url} for review.`,
  });
  if (added && held.state === "claimed")
    applyMove(database, held, {
      ...REVIEW,
      at,
      commandId: signalCommandId("pull_request.linked", url),
    });
};

/** A settled pull request or goal moves the task once per source event. */
const applySettled = (
  database: DatabaseSync,
  held: Held,
  input: { readonly at: string; readonly signal: Settled },
): void => {
  const { at, signal } = input;
  const commandId = signalCommandId(signal.kind, signal.key);
  if (database.prepare(APPLIED).get(held.taskId, commandId) !== undefined)
    return;
  const move = moveOf(database, held, signal);
  if (move !== undefined) applyMove(database, held, { ...move, at, commandId });
};

/**
 * Applies one signal to every task the Session holds by delegation, in the
 * caller's open transaction: the board owns `board_tasks`, and the `github`
 * and `goal` modules reach it through this alone. Each task takes a signal
 * once, as often as its source repeats it.
 */
export const applyBoardSignal = (
  database: DatabaseSync,
  input: {
    readonly at: string;
    readonly sessionId: string;
    readonly signal: BoardSignal;
  },
): void => {
  const { at, sessionId, signal } = input;
  Schema.decodeUnknownSync(Schema.Array(heldSchema))(
    database.prepare(HELD).all(sessionId),
  ).forEach((held) => {
    if (signal.kind === "pull_request.linked")
      applyLinked(database, held, { at, url: signal.url });
    else applySettled(database, held, { at, signal });
  });
};

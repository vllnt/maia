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

/** A reply on the task's thread that links `link`, with an id `key` derives, so the same event adds it once. */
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
): void => {
  database
    .prepare(INSERT_REPLY)
    .run(
      `message_${digestOf("maia.board/link/v1", reply.taskId, reply.key)}`,
      reply.taskId,
      JSON.stringify(reply.author),
      reply.text,
      JSON.stringify([reply.link]),
      reply.at,
    );
};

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

const GOAL =
  "SELECT state FROM session_goals WHERE session_id = ? AND text IS NOT NULL";

const decodeHeld = Schema.decodeUnknownSync(Schema.Array(heldSchema));
const decodeGoal = Schema.decodeUnknownSync(
  Schema.UndefinedOr(Schema.Struct({ state: Schema.String })),
);

type Pull = { readonly number: number; readonly repository: string };

/** A pull request of the Session's that the Node polls, open until a reading says it merged or closed. */
export type FollowedPull = Pull & { readonly state: string };

/** A pull request's address on github.com, as a board task links it. */
const urlOf = ({ number, repository }: Pull): string =>
  `https://github.com/${repository}/pull/${String(number)}`;

/** Where a delegated task belongs: the state, its columns, its activity kind and the outcome a completion keeps. */
type Target = {
  readonly assignments: string;
  readonly kind: "completed" | "updated";
  readonly outcome?: string;
  readonly state: "blocked" | "claimed" | "completed" | "in_review";
};

const BLOCKED: Target = {
  assignments: `state = 'blocked', ${CLEAR_CLAIM}`,
  kind: "updated",
  state: "blocked",
};
const CLAIMED: Target = {
  assignments: "state = 'claimed'",
  kind: "updated",
  state: "claimed",
};
const REVIEW: Target = {
  assignments: "state = 'in_review'",
  kind: "updated",
  state: "in_review",
};
const completed = (outcome: string): Target => ({
  assignments: `state = 'completed', outcome = :outcome, ${CLEAR_CLAIM}`,
  kind: "completed",
  outcome,
  state: "completed",
});

/**
 * The state the Session's work puts its delegated tasks in, from what holds
 * now, whatever order it arrived in: a merged pull request completes them; a
 * failed or spent goal blocks them; an open pull request holds them in
 * review; a done goal completes them; otherwise its Session works on them.
 */
const targetOf = (
  database: DatabaseSync,
  sessionId: string,
  pulls: readonly FollowedPull[],
): Target => {
  const merged = pulls.find(({ state }) => state === "merged");
  if (merged !== undefined) return completed(`pr:${urlOf(merged)}`);
  const goal = decodeGoal(database.prepare(GOAL).get(sessionId))?.state;
  if (goal === "failed" || goal === "budget") return BLOCKED;
  if (pulls.some(({ state }) => state === "open")) return REVIEW;
  return goal === "done" ? completed("goal done") : CLAIMED;
};

/** The move's event. A Node move keeps no receipt, so its event names no command. */
const appendMoveEvent = (
  database: DatabaseSync,
  move: Target & { readonly actor: BoardActor; readonly at: string },
  task: { readonly revision: number; readonly taskId: string },
): void => {
  appendDerivedEvent(database, {
    aggregateId: task.taskId,
    aggregateType: BOARD_TASK_AGGREGATE_TYPE,
    kind: `board.task.${move.kind}`,
    payloadJson: JSON.stringify({
      actor: move.actor,
      revision: String(task.revision),
      state: move.state,
      taskId: task.taskId,
    }),
    recordedAt: move.at,
  });
};

/** The task's row at the move's state, one revision on from the one read. */
const writeMove = (
  database: DatabaseSync,
  { revision: previous, taskId }: Held,
  move: Target & { readonly at: string },
): void => {
  database
    .prepare(
      `UPDATE board_tasks SET ${move.assignments}, revision = :revision,
         updated_at = :at WHERE thread_id = :taskId AND revision = :previous`,
    )
    .run({
      at: move.at,
      ...(move.outcome === undefined ? {} : { outcome: move.outcome }),
      previous,
      revision: previous + 1,
      taskId,
    });
};

/** Moves the task one revision on, with a Node activity entry in the claimant's name, its event, and the tasks its completion readies. */
const applyMove = (
  database: DatabaseSync,
  held: Held,
  move: Target & { readonly at: string },
): void => {
  writeMove(database, held, move);
  const { claimant, revision: previous, taskId } = held;
  const revision = previous + 1;
  const actor = parseActor(claimant);
  const commandId = `board_signal_${digestOf("maia.board/signal/v2", taskId, String(revision))}`;
  appendActivity(database, {
    actor,
    at: move.at,
    commandId,
    ...(move.kind === "updated" ? { fields: ["state"] } : {}),
    kind: move.kind,
    origin: "node",
    revision,
    taskId,
  });
  appendMoveEvent(database, { ...move, actor }, { revision, taskId });
  if (move.kind === "completed")
    readyDependents(database, {
      actor,
      commandId,
      now: move.at,
      receipted: false,
      taskId,
    });
};

/**
 * Settles every task the Session holds by delegation against its work now,
 * in the caller's open transaction: the `github` scope calls it on each
 * link, unlink, reading and goal change, with `followed` reading the
 * Session's pull requests among the ones its poll reads, and the board alone
 * writes `board_tasks`. A task moves when its state changes, never
 * otherwise; an ended Session's task reads `blocked` until a merge or a
 * failed goal settles it. `linked` adds the reply that links a new pull
 * request.
 */
export const reconcileDelegatedTasks = (
  database: DatabaseSync,
  input: {
    readonly at: string;
    readonly followed: () => readonly FollowedPull[];
    readonly linked?: Pull;
    readonly sessionId: string;
  },
): void => {
  const { at, linked, sessionId } = input;
  const held = decodeHeld(database.prepare(HELD).all(sessionId));
  if (held.length === 0) return;
  const target = targetOf(database, sessionId, input.followed());
  held.forEach((task) => {
    if (linked !== undefined)
      appendLinkReply(database, {
        at,
        author: parseActor(task.claimant),
        key: `pr:${urlOf(linked)}`,
        link: { kind: "pull_request", target: urlOf(linked) },
        taskId: task.taskId,
        text: `Opened ${urlOf(linked)} for review.`,
      });
    const settles = target.state === "completed" || target.state === "blocked";
    if (target.state !== task.state && (task.ended === 0 || settles))
      applyMove(database, task, { ...target, at });
  });
};

/**
 * The SQL test that a link's Session, `<link>.session_id`, holds a task by
 * delegation: the `github` poll reads that link, within its bounds, without
 * a wake grant.
 */
export const delegatedSessionSql = (sessionColumn: string): string =>
  `EXISTS (SELECT 1 FROM board_tasks b
    WHERE b.claimant_session_id = ${sessionColumn}
      AND b.claimant IS NOT NULL AND b.lease_expires_at IS NULL
      AND b.state IN ('claimed', 'in_review'))`;

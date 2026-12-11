import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { BOARD_TASK_AGGREGATE_TYPE, type BoardActor } from "@maiaos/protocol";
import { Schema } from "effect";

import { appendDerivedEvent } from "../../storage/journal/index.js";
import {
  appendActivity,
  CLEAR_CLAIM,
  insertMessage,
  parseActor,
  readyDependents,
  writeTask,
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

/** A reply on the task's thread that links `link`, with an id `key` derives, so the same pull request linked again adds it once. */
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
  const id = `message_${digestOf("maia.board/link/v1", reply.taskId, reply.key)}`;
  if (
    database
      .prepare("SELECT 1 FROM board_messages WHERE message_id = ?")
      .get(id)
  )
    return;
  insertMessage(
    { database, now: reply.at },
    {
      author: reply.author,
      id,
      labels: [],
      links: [reply.link],
      text: reply.text,
      threadId: reply.taskId,
    },
  );
};

/** A task a Session holds by a claim with no lease: one a delegation made. */
const DELEGATED = `claimant IS NOT NULL AND lease_expires_at IS NULL
  AND state IN ('claimed', 'in_review')`;

/**
 * Every task a Session holds by delegation, with what settles it, in one
 * read: the address of its Session's oldest merged live pull request, its
 * goal's state, and whether one of `:polled`, the links a poll reads, is
 * its Session's and open.
 */
const HELD = `SELECT t.thread_id AS taskId, t.state, t.revision, t.claimant,
    t.claimant_session_id AS sessionId, t.claimant_session_ended AS ended,
    (SELECT 'https://github.com/' || l.repository || '/pull/' || l.number
      FROM pr_links l WHERE l.session_id = t.claimant_session_id
        AND l.unlinked_at IS NULL
        AND json_extract(l.observation_json, '$.state') = 'merged'
      ORDER BY l.created_at, l.link_id LIMIT 1) AS merged,
    (SELECT g.state FROM session_goals g
      WHERE g.session_id = t.claimant_session_id AND g.text IS NOT NULL) AS goal,
    EXISTS (SELECT 1 FROM pr_links l
      WHERE l.session_id = t.claimant_session_id
        AND l.link_id IN (SELECT value FROM json_each(:polled))
        AND coalesce(json_extract(l.observation_json, '$.state'), 'open') = 'open'
    ) AS reviewing
  FROM board_tasks t
  WHERE t.claimant_session_id IS NOT NULL AND ${DELEGATED}
  ORDER BY t.thread_id`;

const heldSchema = Schema.Struct({
  claimant: Schema.String,
  ended: Schema.Number,
  goal: Schema.NullOr(Schema.String),
  merged: Schema.NullOr(Schema.String),
  reviewing: Schema.Number,
  revision: Schema.Number,
  sessionId: Schema.String,
  state: Schema.Literals(["claimed", "in_review"]),
  taskId: Schema.String,
});
type Held = typeof heldSchema.Type;
const decodeHeld = Schema.decodeUnknownSync(Schema.Array(heldSchema));

type Pull = { readonly number: number; readonly repository: string };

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

/** What settles a task whatever the poll reads: a merged pull request completes it; failing that, a failed or spent goal blocks it. */
const settledTarget = ({ goal, merged }: Held): Target | undefined => {
  if (merged !== null) return completed(`pr:${merged}`);
  return goal === "failed" || goal === "budget" ? BLOCKED : undefined;
};

/** Past that, an open pull request the poll reads holds the task in review; a done goal completes it; otherwise its Session works on it. */
const targetOf = (held: Held): Target => {
  const settled = settledTarget(held);
  if (settled !== undefined) return settled;
  if (held.reviewing === 1) return REVIEW;
  return held.goal === "done" ? completed("goal done") : CLAIMED;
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

/** The task's row at the move's state, one revision on. */
const writeMove = (
  database: DatabaseSync,
  { revision, taskId }: Held,
  move: Target & { readonly at: string },
): void => {
  writeTask(
    { database, now: move.at },
    { id: taskId, revision },
    {
      assignments: move.assignments,
      values: move.outcome === undefined ? {} : { outcome: move.outcome },
    },
  );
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

type Linked = Pull & { readonly sessionId: string };

/**
 * Reads every delegated task once and moves each to the target `pick`
 * names, if any and if it differs. A task whose Session ended moves to
 * `completed` or `blocked` and to no other state. `linked` adds the reply that links its
 * Session's new pull request to each task its Session holds.
 */
const settleHeld = (
  database: DatabaseSync,
  step: {
    readonly at: string;
    readonly linked?: Linked;
    readonly pick: (held: Held) => Target | undefined;
    readonly polled: readonly string[];
  },
): void => {
  const { at, linked, pick, polled } = step;
  decodeHeld(
    database.prepare(HELD).all({ polled: JSON.stringify(polled) }),
  ).forEach((task) => {
    if (linked?.sessionId === task.sessionId)
      appendLinkReply(database, {
        at,
        author: parseActor(task.claimant),
        key: `pr:${urlOf(linked)}`,
        link: { kind: "pull_request", target: urlOf(linked) },
        taskId: task.taskId,
        text: `Opened ${urlOf(linked)} for review.`,
      });
    const target = pick(task);
    if (target === undefined || target.state === task.state) return;
    if (task.ended === 0 || target.kind === "completed" || target === BLOCKED)
      applyMove(database, task, { ...target, at });
  });
};

/**
 * Settles every task a Session holds by delegation, in the caller's open
 * transaction, and returns the links one poll reads, in three fixed phases
 * so no Session's turn decides another's: first every merge and failed or
 * spent goal, which never depend on the poll, releases its claim; then
 * `poll` picks the polled links once, from the claims left; then every task
 * left settles against that one set. That last phase releases a claim when
 * no open pull request of its Session is in the set, and a claim decides no
 * other link's place, so the set stays the one the poll reads. The `github` scope calls it on
 * each link, unlink, watch, reading, poll and goal change; the board alone
 * writes `board_tasks`. A task moves when its state changes, never
 * otherwise.
 */
export const reconcileDelegatedTasks = <TLink>(
  database: DatabaseSync,
  input: {
    readonly at: string;
    readonly idOf: (link: TLink) => string;
    readonly linked?: Linked;
    readonly poll: () => readonly TLink[];
  },
): readonly TLink[] => {
  const { at, idOf, linked, poll } = input;
  settleHeld(database, {
    at,
    ...(linked === undefined ? {} : { linked }),
    pick: settledTarget,
    polled: [],
  });
  const polled = poll();
  settleHeld(database, { at, pick: targetOf, polled: polled.map(idOf) });
  return polled;
};

/**
 * The SQL test that a link's Session, `<link>.session_id`, holds a task by
 * delegation: the `github` poll reads that link, within its bounds, without
 * a wake grant.
 */
export const delegatedSessionSql = (sessionColumn: string): string =>
  `EXISTS (SELECT 1 FROM board_tasks
    WHERE claimant_session_id = ${sessionColumn} AND ${DELEGATED})`;

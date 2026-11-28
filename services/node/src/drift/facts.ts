import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { listAggregateEvents } from "../events/index.js";
import { SESSION_GOAL_AGGREGATE, SESSION_TREE_SQL } from "../goal/index.js";

import { DRIFT_MIN_WORK_ITEMS, type DriftFacts } from "./rules.js";

const goalRowSchema = Schema.Struct({
  holderId: Schema.String,
  openLines: Schema.Number,
  revision: Schema.Number,
  setAt: Schema.String,
});
const decodeGoalRows = Schema.decodeUnknownSync(Schema.Array(goalRowSchema));

/** The goals the Node watches: every active goal of a live Session. */
const WATCHED = `FROM session_goals g JOIN sessions s ON s.session_id = g.session_id
  WHERE g.state = 'active' AND g.text IS NOT NULL
    AND s.state NOT IN ('stopping', 'stopped', 'failed')
    AND s.archived_at IS NULL`;

/** One page of watched goals in Session order, after a cursor. */
const WATCHED_PAGE = `SELECT g.session_id AS holderId, g.set_at AS setAt,
    g.revision AS revision,
    (SELECT COUNT(*) FROM json_each(g.dod_json)
      WHERE json_extract(value, '$.done') IS NULL) AS openLines
  ${WATCHED} AND g.session_id > ?
  ORDER BY g.session_id LIMIT ?`;

const activityRowSchema = Schema.Struct({
  busy: Schema.Number,
  lastActivityAt: Schema.NullOr(Schema.String),
  work: Schema.Number,
});
const decodeActivityRow = Schema.decodeUnknownSync(activityRowSchema);

/** Reads each Session's newest record through the stream's primary key. */
const ACTIVITY = `${SESSION_TREE_SQL}
  SELECT
    (SELECT MAX((SELECT r.recorded_at FROM session_stream_records r
        WHERE r.session_id = tree.session_id
        ORDER BY r.sequence DESC LIMIT 1)) FROM tree) AS lastActivityAt,
    EXISTS (SELECT 1 FROM session_turns t
      WHERE t.session_id IN tree
        AND t.state IN ('queued', 'dispatching', 'running')) AS busy,
    (SELECT COUNT(*) FROM (SELECT 1 FROM session_stream_records r
      WHERE r.session_id IN tree AND r.record_type = 'item.completed'
        AND r.recorded_at >= ?
        AND json_extract(r.record_json, '$.item.kind')
          IN ('command', 'file_change', 'tool_call')
      LIMIT ?)) AS work`;

const promptRowSchema = Schema.Struct({
  openedAt: Schema.String,
  promptId: Schema.String,
  sessionId: Schema.String,
});
const decodePromptRows = Schema.decodeUnknownSync(
  Schema.Array(promptRowSchema),
);

/** Harness approvals and questions, and interactions, that still wait for a person. */
const PROMPTS = `${SESSION_TREE_SQL}
  SELECT approval_id AS promptId, session_id AS sessionId, created_at AS openedAt
    FROM session_approvals
    WHERE session_id IN tree AND status = 'pending' AND expires_at > ?
  UNION ALL
  SELECT i.interaction_id, i.session_id, i.created_at FROM interactions i
    WHERE i.session_id IN tree
      AND (i.expires_at IS NULL OR i.expires_at > ?)
      AND NOT EXISTS (SELECT 1 FROM interaction_resolutions r
        WHERE r.interaction_id = i.interaction_id)
  ORDER BY promptId`;

/**
 * When the goal last changed: its newest `goal.changed` event, whose sequence
 * equals the goal's revision. Once retention prunes that event, the time the
 * goal's text changed stands in.
 */
const goalChangedAt = (
  database: DatabaseSync,
  goal: typeof goalRowSchema.Type,
): string => {
  const [last] = listAggregateEvents(database, {
    afterAggregateSequence: String(goal.revision - 1),
    aggregateId: goal.holderId,
    aggregateType: SESSION_GOAL_AGGREGATE,
    limit: 1,
  });
  return last?.recordedAt ?? goal.setAt;
};

/** The newest mark of a line of any goal under the holder, the holder's own included. */
const MARKED = `${SESSION_TREE_SQL}
  SELECT MAX(json_extract(line.value, '$.done.at')) AS markedAt
  FROM session_goals g, json_each(g.dod_json) line
  WHERE g.session_id IN tree`;
const decodeMarkedRow = Schema.decodeUnknownSync(
  Schema.Struct({ markedAt: Schema.NullOr(Schema.String) }),
);

/**
 * When work under the goal last made progress: the goal's own last change, or
 * a later mark of a line of any goal under it (D-376). A child that marks its
 * own lines keeps every goal above it on goal.
 */
const progressAt = (
  database: DatabaseSync,
  goal: typeof goalRowSchema.Type,
): string => {
  const changedAt = goalChangedAt(database, goal);
  const { markedAt } = decodeMarkedRow(
    database.prepare(MARKED).get(goal.holderId),
  );
  return markedAt !== null && markedAt > changedAt ? markedAt : changedAt;
};

const at = (value: string): number => Date.parse(value);

const factsOf = (
  database: DatabaseSync,
  now: string,
  goal: typeof goalRowSchema.Type,
): DriftFacts => {
  const changedAt = progressAt(database, goal);
  const activity = decodeActivityRow(
    database
      .prepare(ACTIVITY)
      .get(goal.holderId, changedAt, DRIFT_MIN_WORK_ITEMS),
  );
  const prompts = decodePromptRows(
    database.prepare(PROMPTS).all(goal.holderId, now, now),
  );
  return {
    busy: activity.busy === 1,
    holderId: goal.holderId,
    ...(activity.lastActivityAt === null
      ? {}
      : { lastActivityAt: at(activity.lastActivityAt) }),
    openLines: goal.openLines,
    progressAt: at(changedAt),
    prompts: prompts.map((prompt) => ({
      ...prompt,
      openedAt: at(prompt.openedAt),
    })),
    workSinceProgress: activity.work,
  };
};

/** A page of the watched goals: `next` is the cursor of the following page, empty after the last one. */
export type DriftFactsPage = {
  readonly facts: readonly DriftFacts[];
  readonly next: string;
};

/**
 * What the rules read at `now` (an ISO time) for at most `limit` watched
 * goals after the `after` Session ID, in Session order. It reads and never
 * writes.
 */
export const readDriftFacts = (
  database: DatabaseSync,
  now: string,
  page: { readonly after: string; readonly limit: number },
): DriftFactsPage => {
  const goals = decodeGoalRows(
    database.prepare(WATCHED_PAGE).all(page.after, page.limit),
  );
  return {
    facts: goals.map((goal) => factsOf(database, now, goal)),
    next: goals.length < page.limit ? "" : (goals.at(-1)?.holderId ?? ""),
  };
};

/** The Sessions whose goal the Node watches now. */
export const readWatchedHolders = (database: DatabaseSync): Set<string> =>
  new Set(
    database
      .prepare(`SELECT g.session_id AS holderId ${WATCHED}`)
      .all()
      .map((row) => String(row.holderId)),
  );

import type { DatabaseSync } from "node:sqlite";

import {
  MAX_ORCHESTRATION_DAG_DEPTH,
  MAX_ORCHESTRATION_DIRECT_DEPENDENTS,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/**
 * The board's graph check (BRD-1n), run by every write that sets a task's
 * needs: create, plan, promote and needs replace. A needs replace that keeps
 * a subset of its task's needs adds no edge, so it can form no cycle, no
 * longer path and no busier need, and passes even on a graph made before the
 * check. Every write that adds an edge must fit the bounds: no cycle, no
 * dependency path through a written task (its dependents above, its needs
 * below) over the plan bound of 8 tasks, and no need with more than 8
 * dependents. The cycle walk has no depth cut-off, since a graph made before
 * the check may already be deeper than the bound; it visits each task it
 * reaches once. The depth walks stop one level past the bound. So the depth
 * bound and the distinct tasks reached, not the board's size, bound the work
 * under the writer lock.
 */

/** The tasks whose needs one write sets: new tasks, or with `existing` the one task a needs replace changes. */
export type GraphWrite = {
  readonly existing: boolean;
  readonly tasks: readonly {
    readonly id: string;
    readonly needs: readonly string[];
  }[];
};

const LIMIT = MAX_ORCHESTRATION_DAG_DEPTH + 1;

/** Each start's longest path down its needs, in tasks, capped at LIMIT. */
const BELOW = `WITH RECURSIVE below(start, id, depth) AS (
  SELECT value, value, 1 FROM json_each(:starts)
  UNION
  SELECT below.start, n.needed_task_id, below.depth + 1
  FROM below JOIN board_task_needs n ON n.task_id = below.id
  WHERE below.depth < ${String(LIMIT)})
SELECT start, MAX(depth) AS height FROM below GROUP BY start`;

/** The longest chain of tasks that wait on the task, capped at LIMIT. */
const ABOVE = `WITH RECURSIVE above(id, depth) AS (
  SELECT :taskId, 0
  UNION
  SELECT n.task_id, above.depth + 1
  FROM above JOIN board_task_needs n ON n.needed_task_id = above.id
  WHERE above.depth < ${String(LIMIT)})
SELECT MAX(depth) AS height FROM above`;

/** Whether the walk down the needs of the starts reaches the task; it visits each task once, at any depth. */
const REACHES = `WITH RECURSIVE reach(id) AS (
  SELECT value FROM json_each(:starts)
  UNION
  SELECT n.needed_task_id FROM reach JOIN board_task_needs n ON n.task_id = reach.id)
SELECT EXISTS (SELECT 1 FROM reach WHERE id = :taskId) AS found`;

const belowSchema = Schema.Array(
  Schema.Struct({ height: Schema.Number, start: Schema.String }),
);
const heightSchema = Schema.Struct({ height: Schema.Number });
const foundSchema = Schema.Struct({ found: Schema.Number });
const neededSchema = Schema.Array(Schema.Struct({ id: Schema.String }));

const below = (database: DatabaseSync, starts: readonly string[]) =>
  Schema.decodeUnknownSync(belowSchema)(
    database.prepare(BELOW).all({ starts: JSON.stringify(starts) }),
  );

const above = (database: DatabaseSync, taskId: string): number =>
  Schema.decodeUnknownSync(heightSchema)(
    database.prepare(ABOVE).get({ taskId }),
  ).height;

const reaches = (
  database: DatabaseSync,
  starts: readonly string[],
  taskId: string,
): boolean =>
  Schema.decodeUnknownSync(foundSchema)(
    database.prepare(REACHES).get({ starts: JSON.stringify(starts), taskId }),
  ).found > 0;

const currentNeeds = (database: DatabaseSync, taskId: string) =>
  Schema.decodeUnknownSync(neededSchema)(
    database
      .prepare(
        "SELECT needed_task_id AS id FROM board_task_needs WHERE task_id = ?",
      )
      .all(taskId),
  ).map(({ id }) => id);

/**
 * The written tasks' heights over the board: 1 plus the tallest need,
 * written or stored. The written tasks form no cycle among themselves: a
 * plan passed its own graph check, and any other write sets one task's needs.
 */
const writtenHeights = (
  write: GraphWrite,
  stored: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> => {
  const byId = new Map(write.tasks.map((task) => [task.id, task.needs]));
  const heights = new Map<string, number>();
  const height = (id: string): number => {
    const known = heights.get(id);
    if (known !== undefined) return known;
    const tallest = Math.max(
      0,
      ...(byId.get(id) ?? []).map((need) =>
        byId.has(need) ? height(need) : (stored.get(need) ?? 0),
      ),
    );
    heights.set(id, tallest + 1);
    return tallest + 1;
  };
  write.tasks.forEach(({ id }) => height(id));
  return heights;
};

/** A need's dependents that are no written task, whose needs the write sets. */
const DEPENDENTS = `SELECT count(*) AS others FROM board_task_needs
  WHERE needed_task_id = :need
    AND task_id NOT IN (SELECT value FROM json_each(:written))`;
const dependentsSchema = Schema.Struct({ others: Schema.Number });

/** The first stored need that has more than the dependents cap after the write. */
const crowdedNeed = (
  database: DatabaseSync,
  write: GraphWrite,
  stored: readonly string[],
): string | undefined => {
  const written = JSON.stringify(write.tasks.map(({ id }) => id));
  return stored.find((need) => {
    const { others } = Schema.decodeUnknownSync(dependentsSchema)(
      database.prepare(DEPENDENTS).get({ need, written }),
    );
    const after =
      others + write.tasks.filter(({ needs }) => needs.includes(need)).length;
    return after > MAX_ORCHESTRATION_DIRECT_DEPENDENTS;
  });
};

/** The longest path through a written task after the write: its dependents above, when it has any, and its height. */
const deepestPath = (
  database: DatabaseSync,
  write: GraphWrite,
  heights: ReadonlyMap<string, number>,
): number =>
  Math.max(
    ...write.tasks.map(
      ({ id }) =>
        (write.existing ? above(database, id) : 0) + (heights.get(id) ?? 1),
    ),
  );

/**
 * The needs a needs replace adds to its task, and the task a new edge closes
 * a cycle through: an edge A -> B closes one when a walk from B reaches A. A
 * create, plan or promote closes none, as no stored task needs a task it makes.
 */
const replacedEdges = (database: DatabaseSync, write: GraphWrite) => {
  const added = write.tasks.flatMap(({ id, needs }) => {
    const kept = new Set(currentNeeds(database, id));
    return needs.filter((need) => !kept.has(need));
  });
  const looped = write.tasks.find(({ id }) => reaches(database, added, id));
  return { added: added.length, cycle: looped?.id };
};

/**
 * Why the write breaks the board's graph, as the end of a sentence that
 * starts with the caller's subject, or undefined when it fits. The caller
 * checked first that every stored need is a task of the Workspace.
 */
export const boardGraphRefusal = (
  database: DatabaseSync,
  write: GraphWrite,
): string | undefined => {
  const written = new Set(write.tasks.map(({ id }) => id));
  const self = write.tasks.find(({ id, needs }) => needs.includes(id));
  if (self !== undefined) return `contains a self dependency: \`${self.id}\`.`;
  if (write.existing) {
    const { added, cycle } = replacedEdges(database, write);
    if (added === 0) return undefined;
    if (cycle !== undefined) return `contains a cycle through \`${cycle}\`.`;
  }
  const stored = [...new Set(write.tasks.flatMap(({ needs }) => needs))].filter(
    (need) => !written.has(need),
  );
  const crowded = crowdedNeed(database, write, stored);
  if (crowded !== undefined)
    return `gives \`${crowded}\` more than ${String(MAX_ORCHESTRATION_DIRECT_DEPENDENTS)} direct dependents.`;
  const heights = writtenHeights(
    write,
    new Map(
      below(database, stored).map(({ height, start }) => [start, height]),
    ),
  );
  return deepestPath(database, write, heights) > MAX_ORCHESTRATION_DAG_DEPTH
    ? `exceeds the maximum depth of ${String(MAX_ORCHESTRATION_DAG_DEPTH)} tasks.`
    : undefined;
};

/** The Node refuses a create, promote or needs replace that breaks the board's graph with `board_needs_invalid`, before any write. */
export const requireBoardGraph = (
  database: DatabaseSync,
  write: GraphWrite,
): void => {
  const refusal = boardGraphRefusal(database, write);
  if (refusal !== undefined)
    throw makeNodeRuntimeError(
      "board_needs_invalid",
      `The board's task graph ${refusal}`,
    );
};

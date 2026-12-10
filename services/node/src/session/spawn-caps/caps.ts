import type { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_MAX_SESSION_TREE_DESCENDANTS,
  DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS,
  DEFAULT_SESSION_SPAWN_CAPS,
  SESSION_SPAWN_CAP_ERROR_CODES,
  SESSION_SPAWN_CAPS_TARGET,
  type SessionRole,
  type SessionSpawnCaps,
  type SessionSpawnCapsRecord,
  sessionSpawnCapsRecordSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { SESSION_TREE_SQL } from "../../goal/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { readSessionLineage } from "../../session-guard/index.js";
import { childOfSql, sessionParentSql } from "../storage/parent-link/index.js";

/** A parent's children: every one it has, and those that have not ended. */
export type SpawnChildren = { readonly live: number; readonly total: number };

/** What a spawn request claims of its parent, read from the Nodes that hold the parent and its children: its depth and role, and its children on every Node but this one (D-329, D-346). */
export type SpawnClaim = {
  readonly children: SpawnChildren;
  readonly depth: number;
  readonly role: SessionRole;
  readonly sessionId: string;
};

/** No children on any other Node. */
const NO_CHILDREN: SpawnChildren = { live: 0, total: 0 };

/** The longest chain the depth walk follows; past it a cap refuses anyway. */
const MAX_WALK = 64;

const capsRowSchema = Schema.Struct({
  concurrency: Schema.Number,
  depth: Schema.Number,
  fanOut: Schema.Number,
  revision: Schema.NullOr(Schema.Union([Schema.Number, Schema.BigInt])),
  updatedAt: Schema.String,
});
const decodeCapsRow = Schema.decodeUnknownSync(capsRowSchema);
const depthRowSchema = Schema.Struct({ depth: Schema.Number });
const parentRowSchema = Schema.Struct({ parent: Schema.String });
const nullableParentRowSchema = Schema.Struct({
  parent: Schema.NullOr(Schema.String),
});
const decodeNullableParent = Schema.decodeUnknownSync(nullableParentRowSchema);
const childrenRowSchema = Schema.Struct({
  live: Schema.NullOr(Schema.Number),
  total: Schema.Number,
});

const readCapsRow = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT caps.max_concurrency AS concurrency, caps.max_depth AS depth,
         caps.max_fan_out AS fanOut, revisions.revision AS revision,
         caps.updated_at AS updatedAt
       FROM session_spawn_caps AS caps
       LEFT JOIN aggregate_revisions AS revisions
         ON revisions.aggregate_type = ? AND revisions.aggregate_id = caps.stream
       WHERE caps.stream = ?`,
    )
    .get(SESSION_SPAWN_CAPS_TARGET.type, SESSION_SPAWN_CAPS_TARGET.id);

/** The caps a person set on this Node, or the defaults at revision 0. */
export const readSpawnCaps = (
  database: DatabaseSync,
): SessionSpawnCapsRecord => {
  const row = readCapsRow(database);
  if (row === undefined)
    return sessionSpawnCapsRecordSchema.parse({
      caps: DEFAULT_SESSION_SPAWN_CAPS,
      revision: "0",
      source: "default",
    });
  const value = decodeCapsRow(row);
  // Caps without their revision are not trusted, never read as defaults.
  if (value.revision === null)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The spawn caps have no revision.",
    );
  return sessionSpawnCapsRecordSchema.parse({
    caps: {
      concurrency: value.concurrency,
      depth: value.depth,
      fanOut: value.fanOut,
    },
    revision: value.revision.toString(),
    source: "node",
    updatedAt: value.updatedAt,
  });
};

const holdsSession = (database: DatabaseSync, sessionId: string): boolean =>
  database
    .prepare("SELECT 1 FROM sessions WHERE session_id = ?")
    .get(sessionId) !== undefined;

const delegatedDepth = (
  database: DatabaseSync,
  sessionId: string,
): number | undefined => {
  const row = database
    .prepare("SELECT depth FROM session_delegations WHERE child_session_id = ?")
    .get(sessionId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(depthRowSchema)(row).depth;
};

/** The parent of a Session this Node created under it: an orchestrator's child, or a stored spawn of the removed `session.spawn` (D-338). */
const localParent = (
  database: DatabaseSync,
  sessionId: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT parent_session_id AS parent FROM session_lineage
         WHERE session_id = ? AND parent_session_id IS NOT NULL
       UNION ALL
       SELECT parent_session_id FROM session_spawns WHERE child_session_id = ?`,
    )
    .get(sessionId, sessionId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(parentRowSchema)(row).parent;
};

type WalkState = { readonly hops: number; readonly visited: Set<string> };

const walkDepth = (
  database: DatabaseSync,
  at: string,
  { hops, visited }: WalkState,
): number => {
  if (visited.has(at))
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `Session ${at} is part of a parent-link cycle.`,
    );
  if (hops >= MAX_WALK) return MAX_WALK;
  const recorded = delegatedDepth(database, at);
  if (recorded !== undefined) return hops + recorded;
  visited.add(at);
  const parent = localParent(database, at);
  return parent === undefined
    ? hops
    : walkDepth(database, parent, { hops: hops + 1, visited });
};

/**
 * The spawn depth of a Session this Node holds, or undefined when it holds
 * none: the hops up its local chain, plus the depth a delegated ancestor
 * recorded for the part of the chain on other Nodes.
 */
export const readSpawnDepth = (
  database: DatabaseSync,
  sessionId: string,
): number | undefined =>
  holdsSession(database, sessionId)
    ? walkDepth(database, sessionId, { hops: 0, visited: new Set() })
    : undefined;

/** A Session's parent on this Node across all three parent-link tables, or undefined at a local root. */
const linkedParent = (
  database: DatabaseSync,
  sessionId: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT ${sessionParentSql} AS parent FROM sessions WHERE sessions.session_id = ?`,
    )
    .get(sessionId);
  return row === undefined
    ? undefined
    : (decodeNullableParent(row).parent ?? undefined);
};

/** Walks all three parent-link tables to the tree root on this Node, failing closed on cycles or excessive depth. */
const walkRoot = (
  database: DatabaseSync,
  at: string,
  { hops, visited }: WalkState,
): string => {
  if (visited.has(at))
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `Session ${at} is part of a parent-link cycle.`,
    );
  if (hops >= MAX_WALK)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `The parent-link chain for Session ${at} exceeded ${String(MAX_WALK)} hops.`,
    );
  visited.add(at);
  const parent = linkedParent(database, at);
  return parent === undefined
    ? at
    : walkRoot(database, parent, { hops: hops + 1, visited });
};

/** Descendants held on this Node below `sessionId`'s tree root, excluding the root itself. */
export const readTreeDescendants = (
  database: DatabaseSync,
  sessionId: string,
): SpawnChildren => {
  const rootId = walkRoot(database, sessionId, { hops: 0, visited: new Set() });
  const row = database
    .prepare(
      `${SESSION_TREE_SQL}
       SELECT COUNT(*) AS total,
         SUM(sessions.state NOT IN ('failed', 'stopped')) AS live
       FROM tree
       JOIN sessions ON sessions.session_id = tree.session_id
       WHERE tree.session_id != ?`,
    )
    .get(rootId, rootId);
  const value = Schema.decodeUnknownSync(childrenRowSchema)(row);
  return { live: value.live ?? 0, total: value.total };
};

/** The children this Node holds of one parent, through any parent link. */
export const readSpawnChildren = (
  database: DatabaseSync,
  parentSessionId: string,
): SpawnChildren => {
  const row = database
    .prepare(
      `SELECT COUNT(*) AS total,
         SUM(sessions.state NOT IN ('failed', 'stopped')) AS live
       FROM sessions WHERE ${childOfSql}`,
    )
    .get(parentSessionId, parentSessionId, parentSessionId);
  const value = Schema.decodeUnknownSync(childrenRowSchema)(row);
  return { live: value.live ?? 0, total: value.total };
};

const capRefused = (
  cap: keyof SessionSpawnCaps,
  message: string,
  retryable = false,
) =>
  makeNodeRuntimeError(SESSION_SPAWN_CAP_ERROR_CODES[cap], message, retryable);

/**
 * The one check at every point a child Session becomes live, a create or the
 * resume of a stopped or failed child (D-336): the live children the claim
 * names on the other Nodes plus the ones this Node holds now stay below the
 * concurrency cap.
 */
const requireLiveSlot = (caps: SessionSpawnCaps, live: number): void => {
  if (live >= caps.concurrency)
    throw capRefused(
      "concurrency",
      `The spawn concurrency cap is ${String(caps.concurrency)} live children per parent Session, and this Session has ${String(live)}.`,
      true,
    );
};

const requireTreeTotalSlot = (total: number): void => {
  if (total >= DEFAULT_MAX_SESSION_TREE_DESCENDANTS)
    throw capRefused(
      "fanOut",
      `The Node tree fan-out cap is ${String(DEFAULT_MAX_SESSION_TREE_DESCENDANTS)} descendants per root Session, and this tree has ${String(total)}.`,
    );
};

const requireTreeLiveSlot = (live: number): void => {
  if (live >= DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS)
    throw capRefused(
      "concurrency",
      `The Node tree concurrency cap is ${String(DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS)} live descendants per root Session, and this tree has ${String(live)}.`,
      true,
    );
};

/**
 * Until a signed home-Node grant (D-343) can carry an orchestrator's standing
 * across Nodes, every child of an orchestrator lives on its own Node
 * (D-346): that Node counts every child the orchestrator has, including the
 * ones its Session credential creates, which carry no claim.
 */
const requireOrchestratorHome = (
  database: DatabaseSync,
  claim: SpawnClaim,
): void => {
  if (claim.role === "orchestrator" && !holdsSession(database, claim.sessionId))
    throw makeNodeRuntimeError(
      "storage_conflict",
      `Session ${claim.sessionId} is an orchestrator on another Node, and every child of an orchestrator lives on its own Node: spawn the child on the parent's Node.`,
    );
};

/**
 * Whether the caps admit one more child of the claimed parent, and the depth
 * that child takes. Each count is the children the claim names on the other
 * Nodes plus the ones this Node holds now (D-329), so a claim never lowers a
 * count this Node can see. The depth is the larger of the claim and this
 * Node's own record.
 */
export const requireSpawnCaps = (
  database: DatabaseSync,
  claim: SpawnClaim,
): number => {
  requireOrchestratorHome(database, claim);
  const { caps } = readSpawnCaps(database);
  const held = readSpawnChildren(database, claim.sessionId);
  const depth =
    Math.max(claim.depth, readSpawnDepth(database, claim.sessionId) ?? 0) + 1;
  if (depth > caps.depth)
    throw capRefused(
      "depth",
      `The spawn depth cap is ${String(caps.depth)}; a child of this Session would have depth ${String(depth)}.`,
    );
  const total = claim.children.total + held.total;
  if (total >= caps.fanOut)
    throw capRefused(
      "fanOut",
      `The spawn fan-out cap is ${String(caps.fanOut)} children per parent Session, and this Session has ${String(total)}.`,
    );
  requireLiveSlot(caps, claim.children.live + held.live);
  const tree = readTreeDescendants(database, claim.sessionId);
  requireTreeTotalSlot(tree.total);
  requireTreeLiveSlot(tree.live);
  return depth;
};

/**
 * The caps of a child a Session's own credential creates (D-338), read in the
 * transaction that inserts it, beside the Session guard's own limits (D-151):
 * the lower limit wins. The parent is an orchestrator this Node holds, and each
 * of its children lives here (D-346), so this Node's count is the whole count.
 */
export const requireSessionChildCaps = (
  database: DatabaseSync,
  parentSessionId: string,
): number =>
  requireSpawnCaps(database, {
    children: NO_CHILDREN,
    depth: 0,
    role: "orchestrator",
    sessionId: parentSessionId,
  });

/** Whether the spawn depth cap admits a child of a Session at this spawn depth. */
export const capsAdmitChildAt = (
  database: DatabaseSync,
  depth: number,
): boolean => depth < readSpawnCaps(database).caps.depth;

/** What a resumed child claims of its parent: the parent, and its children on every Node but this one. */
export type ResumeClaim = Pick<SpawnClaim, "children" | "sessionId">;

/**
 * Whether the concurrency cap admits a stopped or failed child of
 * `parentSessionId` back to live, read in the transaction that resumes it
 * (D-336). Depth and fan-out do not change: the resume creates no child.
 * A local orchestrator's children all live here (D-346), so its stored role
 * proves an absent remote count is zero for a resume before turn delivery.
 * An explicit resume or a different parent needs a claim. A claim for
 * another parent always fails.
 */
export const requireResumeSlot = (
  database: DatabaseSync,
  parentSessionId: string,
  input: { claim?: ResumeClaim; inferLocalParent?: boolean },
): void => {
  const { claim, inferLocalParent } = input;
  const localOrchestrator =
    inferLocalParent === true &&
    holdsSession(database, parentSessionId) &&
    readSessionLineage(database, parentSessionId).role === "orchestrator";
  if (
    (claim === undefined && !localOrchestrator) ||
    (claim !== undefined && claim.sessionId !== parentSessionId)
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      `This Session is a child of Session ${parentSessionId}, and a resume counts against its concurrency cap: carry the parent's children on the other Nodes, as 'maia session resume' does.`,
    );
  requireLiveSlot(
    readSpawnCaps(database).caps,
    (claim?.children.live ?? 0) +
      readSpawnChildren(database, parentSessionId).live,
  );
  requireTreeLiveSlot(readTreeDescendants(database, parentSessionId).live);
};

import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type LocalNodeRequestPayload,
  SESSION_CHILD_TARGET_TYPE,
  type SessionRemoteChild,
  sessionRemoteChildSchema,
  type SessionSpawnRecordResult,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

type Record = Extract<
  LocalNodeRequestPayload,
  { readonly method: "session.spawn.record" }
>["parameters"];

/** What a record reads and writes: the Node's connection, the actor and the instant. */
export type RecordContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
};

const METHOD = "session.spawn.record";

/** The most children on other Nodes one parent lists: the highest fan-out cap. */
const MAX_LISTED = 64;

const rowSchema = Schema.Struct({
  linkedAt: Schema.String,
  node: Schema.String,
  observedState: Schema.NullOr(Schema.String),
  orphanedAt: Schema.NullOr(Schema.String),
  parentSessionId: Schema.String,
  sessionId: Schema.String,
  state: Schema.String,
});
const decodeRow = Schema.decodeUnknownSync(rowSchema);

const SELECT = `SELECT child_session_id AS sessionId, parent_session_id AS parentSessionId,
    node, state, observed_state AS observedState, linked_at AS linkedAt,
    orphaned_at AS orphanedAt
  FROM session_remote_children`;

const childOf = (row: unknown): SessionRemoteChild => {
  const value = decodeRow(row);
  return sessionRemoteChildSchema.parse({
    linkedAt: value.linkedAt,
    node: value.node,
    sessionId: value.sessionId,
    state: value.state,
    ...(value.observedState === null
      ? {}
      : { observedState: value.observedState }),
    ...(value.orphanedAt === null ? {} : { orphanedAt: value.orphanedAt }),
  });
};

/**
 * The child as this Node can follow it: `unreachable` when this Node has no
 * ready registered Node of the child's Node's name, the bridge its parent's
 * wakes read through. Read from the registry each time, never stored.
 */
const withReach = (
  database: DatabaseSync,
  child: SessionRemoteChild,
): SessionRemoteChild =>
  database
    .prepare("SELECT 1 FROM remote_nodes WHERE name = ? AND state = 'ready'")
    .get(child.node) === undefined
    ? { ...child, unreachable: true }
    : child;

const readRow = (database: DatabaseSync, childSessionId: string) => {
  const row = database
    .prepare(`${SELECT} WHERE child_session_id = ?`)
    .get(childSessionId);
  return row === undefined ? undefined : decodeRow(row);
};

/** The children a parent this Node holds has on other Nodes, oldest link first. */
export const readRemoteChildren = (
  database: DatabaseSync,
  parentSessionId: string,
): readonly SessionRemoteChild[] =>
  database
    .prepare(
      `${SELECT} WHERE parent_session_id = ? ORDER BY linked_at, child_session_id LIMIT ?`,
    )
    .all(parentSessionId, MAX_LISTED)
    .map((row) => withReach(database, childOf(row)));

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

const holds = (database: DatabaseSync, sessionId: string): boolean =>
  database
    .prepare("SELECT 1 FROM sessions WHERE session_id = ?")
    .get(sessionId) !== undefined;

/** A Session in one of these states has ended: what a pending cancel waits for. */
const ENDED: ReadonlySet<string> = new Set(["failed", "stopped"]);

type Row = ReturnType<typeof decodeRow>;

/** A record that names a link this Node holds: the same parent and Node. */
const requireLink = (row: Row | undefined, input: Record): Row => {
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `This Node records no child ${input.childSessionId} of Session ${input.parentSessionId} on another Node.`,
    );
  if (row.parentSessionId !== input.parentSessionId || row.node !== input.node)
    throw conflict(
      `Child ${input.childSessionId} is linked to Session ${row.parentSessionId} on Node ${row.node}.`,
    );
  return row;
};

/**
 * Checks a record against the link it changes. A link names a parent this
 * Node holds and a child it does not. An orphan needs a link. A
 * reconciliation needs an orphan and a state its Node reported that has
 * ended, since an orphan is a cancel that never got its answer: the client
 * stops the child before it reconciles it.
 */
const requireRecordable = (database: DatabaseSync, input: Record): void => {
  const row = readRow(database, input.childSessionId);
  if (input.outcome === "linked") {
    if (!holds(database, input.parentSessionId))
      throw makeNodeRuntimeError(
        "resource_not_found",
        `This Node does not hold Session ${input.parentSessionId}.`,
      );
    if (holds(database, input.childSessionId))
      throw conflict(
        `This Node holds Session ${input.childSessionId}; a child on this Node needs no link.`,
      );
    if (row === undefined) return;
    if (requireLink(row, input).state === "orphaned")
      throw conflict(
        `Child ${input.childSessionId} is orphaned; reconcile it before linking it again.`,
      );
    return;
  }
  const linked = requireLink(row, input);
  if (input.outcome === "orphaned") return;
  if (linked.state !== "orphaned")
    throw conflict(`Child ${input.childSessionId} is not orphaned.`);
  if (!ENDED.has(input.state ?? ""))
    throw conflict(
      `Child ${input.childSessionId} is ${input.state ?? "unknown"} on Node ${input.node}; stop it there before reconciling it, since its parent's cancel is pending.`,
    );
};

const identityOf = (actorId: string, input: Record) => ({
  actorId,
  commandId: input.commandId,
  method: METHOD,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.session-spawn-record/command/v1",
        actorId,
        input.commandId,
        input.parentSessionId,
        input.childSessionId,
        input.node,
        input.outcome,
        input.state ?? "",
      ]),
    )
    .digest("hex"),
});

/** The child a record leaves: a link keeps its first instant and last reported state, an orphan its first orphan instant. */
const nextChild = (
  row: Row | undefined,
  input: Record,
  now: string,
): SessionRemoteChild => {
  const observedState = input.state ?? row?.observedState ?? undefined;
  const orphanedAt =
    input.outcome === "orphaned" ? (row?.orphanedAt ?? now) : undefined;
  return sessionRemoteChildSchema.parse({
    linkedAt: row?.linkedAt ?? now,
    node: input.node,
    sessionId: input.childSessionId,
    state: orphanedAt === undefined ? "linked" : "orphaned",
    ...(observedState === undefined ? {} : { observedState }),
    ...(orphanedAt === undefined ? {} : { orphanedAt }),
  });
};

/** SQL NULL for a field the child does not carry. */
const orNull = (value: string | undefined) =>
  Option.getOrNull(Option.fromUndefinedOr(value));

const writeChild = (
  { database, now }: Pick<RecordContext, "database" | "now">,
  parentSessionId: string,
  child: SessionRemoteChild,
): void => {
  database
    .prepare(
      `INSERT INTO session_remote_children(child_session_id, parent_session_id,
         node, state, observed_state, linked_at, orphaned_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(child_session_id) DO UPDATE SET
         state = excluded.state,
         observed_state = excluded.observed_state,
         orphaned_at = excluded.orphaned_at,
         updated_at = excluded.updated_at`,
    )
    .run(
      child.sessionId,
      parentSessionId,
      child.node,
      child.state,
      orNull(child.observedState),
      child.linkedAt,
      orNull(child.orphanedAt),
      now,
    );
};

const resultSchema = Schema.fromJsonString(
  Schema.Struct({ child: Schema.Unknown }),
);
const decodeResult = Schema.decodeUnknownSync(resultSchema);

const resultOf = (
  database: DatabaseSync,
  input: Record,
  persisted: PersistedCommandResult,
): SessionSpawnRecordResult => ({
  child: withReach(
    database,
    sessionRemoteChildSchema.parse(decodeResult(persisted.resultJson).child),
  ),
  delivery: persisted.duplicate ? "duplicate" : "new",
  method: METHOD,
  parentSessionId: input.parentSessionId,
  receipt: commandReceiptFromPersisted(input.commandId, persisted),
});

const EVENT_TYPES = {
  linked: "session.child.linked",
  orphaned: "session.child.orphaned",
  reconciled: "session.child.reconciled",
} as const;

const targetOf = (childSessionId: string) => ({
  aggregateId: childSessionId,
  aggregateType: SESSION_CHILD_TARGET_TYPE,
});

/** Commits the record's receipt, event and row in one transaction, at the child's next revision. */
const commitRecord = (
  context: RecordContext,
  input: Record,
  child: SessionRemoteChild,
): PersistedCommandResult => {
  const target = targetOf(input.childSessionId);
  return commitCommandWithMutation({
    database: context.database,
    input: {
      ...identityOf(context.actorId, input),
      ...target,
      eventPayloadJson: JSON.stringify({
        child,
        parentSessionId: input.parentSessionId,
      }),
      eventType: EVENT_TYPES[input.outcome],
      expectedRevision: BigInt(
        getAggregateRevision(context.database, target) ?? "0",
      ),
      resultJson: JSON.stringify({ child }),
      targetId: input.childSessionId,
      targetType: SESSION_CHILD_TARGET_TYPE,
    },
    mutate: () => {
      writeChild(context, input.parentSessionId, child);
    },
    recordedAt: context.now,
  });
};

/**
 * Journals one record of a child on another Node, with its receipt and its
 * `session.child.*` event, in one transaction. A command ID already used
 * returns its first receipt. `reconciled`, with the state the child's Node
 * reported, is the one record that clears an orphan; nothing here marks a
 * child stopped.
 */
export const recordRemoteChild = (
  context: RecordContext,
  input: Record,
): SessionSpawnRecordResult => {
  const identity = identityOf(context.actorId, input);
  const existing = findPersistedCommand(context.database, identity);
  if (existing !== undefined)
    return resultOf(context.database, input, existing);
  requireRecordable(context.database, input);
  const child = nextChild(
    readRow(context.database, input.childSessionId),
    input,
    context.now,
  );
  return resultOf(context.database, input, commitRecord(context, input, child));
};

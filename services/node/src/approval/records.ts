import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type Approval,
  APPROVAL_AGGREGATE_TYPE,
  APPROVAL_SCHEMA_VERSION,
  type ApprovalListParameters,
  approvalSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  INBOX_PERSON_PRINCIPAL,
  postInboxItem,
  settleInboxItemOfApproval,
} from "../inbox/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { markSessionActivity } from "../session/activity/index.js";
import { recordChildWake } from "../session/parent-wake/storage/index.js";
import {
  commitCommandWithMutation,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

/** What an adapter knows about one request its worker holds open. */
export type ApprovalOpening = Pick<
  Approval,
  | "approvalId"
  | "executor"
  | "forSessionOffered"
  | "kind"
  | "options"
  | "questions"
  | "reason"
  | "sessionId"
  | "summary"
  | "turnId"
  | "workspaceId"
>;

/** Requests one Session may have waiting for a person at once. */
export const MAX_PENDING_APPROVALS_PER_SESSION = 16;

/** The actor of every resolution the Node makes itself: expiry and stop. */
export const NODE_APPROVAL_ACTOR = "node";

export const hashApprovalInput = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Binds a decision to the exact request: what the worker asks, where and when. */
export const approvalRequestDigest = (opening: ApprovalOpening): string =>
  `sha256:${hashApprovalInput([
    opening.approvalId,
    opening.sessionId,
    opening.turnId,
    opening.kind,
    opening.summary,
    opening.reason,
    opening.options?.map((option) => [option.optionId, option.label]),
    opening.forSessionOffered,
    // A request that names its questions binds them too; any other keeps the digest it always had.
    ...(opening.questions === undefined ? [] : [opening.questions]),
  ])}`;

const decodeRecord = Schema.decodeUnknownSync(
  Schema.Struct({ recordJson: Schema.fromJsonString(Schema.Unknown) }),
);
const decodeId = Schema.decodeUnknownSync(
  Schema.Struct({ approvalId: Schema.String }),
);

const parseRecord = (row: unknown): Approval => {
  try {
    return approvalSchema.parse(decodeRecord(row).recordJson);
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The stored approval is invalid.",
    );
  }
};

export const readApproval = (
  database: DatabaseSync,
  approvalId: string,
): Approval => {
  const row = database
    .prepare(
      "SELECT record_json AS recordJson FROM session_approvals WHERE approval_id = ?",
    )
    .get(approvalId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The approval is unavailable.",
    );
  return parseRecord(row);
};

/** The Session an approval belongs to, read without decoding the record, so a caller can check ownership first. */
export const approvalSessionId = (
  database: DatabaseSync,
  approvalId: string,
): string => {
  const row = database
    .prepare(
      "SELECT session_id AS sessionId FROM session_approvals WHERE approval_id = ?",
    )
    .get(approvalId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The approval is unavailable.",
    );
  return Schema.decodeUnknownSync(Schema.Struct({ sessionId: Schema.String }))(
    row,
  ).sessionId;
};

const LIST_ORDER = "ORDER BY created_at DESC, approval_id DESC LIMIT ?";

/** Newest first; pending ones unless the caller asks for resolved ones too. */
export const listApprovals = (
  database: DatabaseSync,
  parameters: ApprovalListParameters,
): readonly Approval[] => {
  const conditions = [
    ...(parameters.sessionId === undefined ? [] : ["session_id = ?"]),
    ...(parameters.pendingOnly === false ? [] : ["status = 'pending'"]),
  ];
  const where =
    conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
  return database
    .prepare(
      `SELECT record_json AS recordJson FROM session_approvals ${where} ${LIST_ORDER}`,
    )
    .all(
      ...(parameters.sessionId === undefined ? [] : [parameters.sessionId]),
      parameters.limit,
    )
    .map(parseRecord);
};

export const pendingApprovalIds = (database: DatabaseSync): string[] =>
  database
    .prepare(
      "SELECT approval_id AS approvalId FROM session_approvals WHERE status = 'pending' ORDER BY created_at",
    )
    .all()
    .map((row) => decodeId(row).approvalId);

/** A receipt result keeps the decision but never a worker's answer text. */
const receiptRecord = (approval: Approval): string => {
  if (approval.resolution?.answer === undefined)
    return JSON.stringify(approval);
  const { answer: _answer, ...resolution } = approval.resolution;
  return JSON.stringify({ ...approval, resolution });
};

export type ApprovalCommit = {
  readonly actorId: string;
  readonly approval: Approval;
  readonly commandId: string;
  readonly method: string;
  readonly requestDigest: string;
};

const eventOf = (approval: Approval) => ({
  eventPayloadJson: JSON.stringify({
    actorId: approval.resolution?.actorId,
    approvalId: approval.approvalId,
    guardRevision: approval.resolution?.guardRevision,
    kind: approval.kind,
    sessionId: approval.sessionId,
    status: approval.status,
    turnId: approval.turnId,
  }),
  eventType:
    approval.status === "pending" ? "approval.requested" : "approval.resolved",
  expectedRevision: approval.status === "pending" ? 0n : 1n,
});

/** Commits one approval command with its receipt and event, then its row. */
export const commitApproval = (
  database: DatabaseSync,
  { actorId, approval, commandId, method, requestDigest }: ApprovalCommit,
  write: { readonly mutate: () => void; readonly now: string },
): PersistedCommandResult =>
  commitCommandWithMutation({
    database,
    input: {
      ...eventOf(approval),
      actorId,
      aggregateId: approval.approvalId,
      aggregateType: APPROVAL_AGGREGATE_TYPE,
      commandId,
      method,
      requestDigest,
      resultJson: receiptRecord(approval),
      targetId: approval.approvalId,
      targetType: APPROVAL_AGGREGATE_TYPE,
    },
    mutate: write.mutate,
    recordedAt: write.now,
  });

export const writeApprovalRecord = (
  database: DatabaseSync,
  approval: Approval,
): void => {
  database
    .prepare(
      "UPDATE session_approvals SET status = ?, record_json = ? WHERE approval_id = ?",
    )
    .run(approval.status, JSON.stringify(approval), approval.approvalId);
  const at = approval.resolution?.resolvedAt ?? approval.createdAt;
  settleInboxItemOfApproval(database, approval.approvalId, at);
  markSessionActivity(database, approval.sessionId, at);
};

/** Records the wake a new request owes the Session's opted-in parent, if it has one. */
const wakeParentOf = (database: DatabaseSync, approval: Approval): void => {
  recordChildWake(database, {
    approvalId: approval.approvalId,
    childSessionId: approval.sessionId,
    reason: approval.kind === "question" ? "question" : "approval",
    recordedAt: approval.createdAt,
  });
};

const insertApproval = (database: DatabaseSync, approval: Approval): void => {
  database
    .prepare(
      `INSERT INTO session_approvals(approval_id, session_id, turn_id, kind, status, record_json, created_at, expires_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .run(
      approval.approvalId,
      approval.sessionId,
      approval.turnId,
      approval.kind,
      JSON.stringify(approval),
      approval.createdAt,
      approval.expiresAt,
    );
  postInboxItem(
    database,
    {
      approvalId: approval.approvalId,
      kind: approval.kind === "question" ? "question" : "approval",
      principalId: INBOX_PERSON_PRINCIPAL,
      sessionId: approval.sessionId,
      turnId: approval.turnId,
    },
    approval.createdAt,
  );
  markSessionActivity(database, approval.sessionId, approval.createdAt);
  wakeParentOf(database, approval);
};

const pendingCount = Schema.decodeUnknownSync(
  Schema.Struct({ pending: Schema.Number }),
);

/** A worker cannot flood a person: the Node refuses a request past the limit. */
const requirePendingCapacity = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): void => {
  const { pending } = pendingCount(
    database
      .prepare(
        "SELECT count(*) AS pending FROM session_approvals WHERE session_id = ? AND status = 'pending' AND expires_at > ?",
      )
      .get(sessionId, now),
  );
  if (pending >= MAX_PENDING_APPROVALS_PER_SESSION)
    throw makeNodeRuntimeError(
      "approval_pending_limit",
      `The Session already has ${String(MAX_PENDING_APPROVALS_PER_SESSION)} requests waiting for a person.`,
    );
};

/**
 * Records a new pending request, its receipt naming the Session that asks;
 * refuses one past the Session's pending limit.
 */
export const openApproval = (
  database: DatabaseSync,
  opening: ApprovalOpening,
  { expiresAt, now }: { readonly expiresAt: string; readonly now: string },
): Approval => {
  requirePendingCapacity(database, opening.sessionId, now);
  const approval = approvalSchema.parse({
    ...opening,
    createdAt: now,
    expiresAt,
    requestDigest: approvalRequestDigest(opening),
    revision: "1",
    schemaVersion: APPROVAL_SCHEMA_VERSION,
    status: "pending",
  });
  const command = {
    actorId: `actor_${opening.sessionId}`,
    approval,
    commandId: `approval.request.${opening.approvalId}`,
    method: "approval.request",
    requestDigest: hashApprovalInput(approval.requestDigest),
  };
  const mutate = () => {
    insertApproval(database, approval);
  };
  commitApproval(database, command, { mutate, now });
  return approval;
};

type Closing = {
  readonly approvalId: string;
  readonly now: string;
  readonly reason: string;
  readonly status: "cancelled" | "expired";
};

const closedRecord = (current: Approval, closing: Closing): Approval =>
  approvalSchema.parse({
    ...current,
    resolution: {
      actorId: NODE_APPROVAL_ACTOR,
      reason: closing.reason,
      resolvedAt: closing.now,
    },
    revision: "2",
    status: closing.status,
  });

/**
 * The Node denies a request nobody answered: `expired` at its deadline,
 * `cancelled` when its Session or turn ends. A request a person already
 * resolved keeps that resolution.
 */
export const closeApproval = (
  database: DatabaseSync,
  closing: Closing,
): Approval => {
  const current = readApproval(database, closing.approvalId);
  if (current.status !== "pending") return current;
  const approval = closedRecord(current, closing);
  const { approvalId, now, status } = closing;
  const command = {
    actorId: NODE_APPROVAL_ACTOR,
    approval,
    commandId: `approval.${status}.${approvalId}`,
    method: status === "expired" ? "approval.expire" : "approval.cancel",
    requestDigest: hashApprovalInput([approvalId, status]),
  };
  const mutate = () => {
    writeApprovalRecord(database, approval);
  };
  commitApproval(database, command, { mutate, now });
  return approval;
};

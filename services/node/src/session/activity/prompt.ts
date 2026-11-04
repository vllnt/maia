import type { DatabaseSync } from "node:sqlite";

import { type ApprovalPrompt, approvalSchema } from "@maiaos/protocol";
import { Schema } from "effect";

const decodeRecordJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);

/**
 * The part of a stored approval a reader of a waiting Session sees: its
 * identity, kind, expiry, text and options, never the digest, the worker's
 * reason or a resolution. An unreadable record has no prompt.
 */
export const decodePrompt = (
  recordJson: null | string | undefined,
): ApprovalPrompt | undefined => {
  if (recordJson === null || recordJson === undefined) return undefined;
  const record = decodeRecordJson(recordJson);
  if (record._tag === "None") return undefined;
  const parsed = approvalSchema.safeParse(record.value);
  if (!parsed.success) return undefined;
  const { approvalId, expiresAt, kind, options, summary } = parsed.data;
  return {
    approvalId,
    expiresAt,
    kind,
    ...(options === undefined ? {} : { options }),
    summary,
  };
};

/** A pending approval's prompt, if its record is readable. */
export const readPrompt = (
  database: DatabaseSync,
  approvalId: string,
): ApprovalPrompt | undefined => {
  const row = database
    .prepare(
      "SELECT record_json AS recordJson FROM session_approvals WHERE approval_id = ?",
    )
    .get(approvalId);
  return typeof row?.recordJson === "string"
    ? decodePrompt(row.recordJson)
    : undefined;
};

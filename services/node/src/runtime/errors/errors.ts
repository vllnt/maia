import {
  ADOPTION_REFUSED_ERROR_CODE,
  APPROVAL_ERROR_CODES,
  HOLD_ADMISSION_ERROR_CODE,
  INTERACTION_EXPIRED_ERROR_CODE,
  PORT_LEASE_ERROR_CODES,
  RUN_LEDGER_ERROR_CODES,
  SESSION_GUARD_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Schema } from "effect";

export const nodeRuntimeErrorCodeSchema = Schema.Literals([
  ADOPTION_REFUSED_ERROR_CODE,
  "already_running",
  ...APPROVAL_ERROR_CODES,
  "authentication_failed",
  "command_not_implemented",
  "configuration_ambiguous",
  "configuration_conflict",
  "configuration_invalid",
  "configuration_recovery_required",
  "configuration_write_failed",
  "deadline_exceeded",
  "frame_invalid",
  "frame_too_large",
  HOLD_ADMISSION_ERROR_CODE,
  "internal_error",
  INTERACTION_EXPIRED_ERROR_CODE,
  "mailbox_saturated",
  "outcome_unknown",
  "path_invalid",
  ...PORT_LEASE_ERROR_CODES,
  "resource_cleanup_failed",
  ...RUN_LEDGER_ERROR_CODES,
  "repository_invalid",
  "repository_unavailable",
  "resource_not_found",
  SESSION_ROLE_DENIED_ERROR_CODE,
  "saturated",
  SESSION_GUARD_ERROR_CODES.maxDepth,
  SESSION_GUARD_ERROR_CODES.maxLeasesPerSession,
  SESSION_GUARD_ERROR_CODES.maxLiveChildren,
  SESSION_GUARD_ERROR_CODES.maxMessagesPerMinute,
  "storage_conflict",
  "storage_corrupt",
  "storage_failed",
  "transport_failed",
]);

export type NodeRuntimeErrorCode = typeof nodeRuntimeErrorCodeSchema.Type;

export const nodeRuntimeErrorSchema = Schema.TaggedStruct("NodeRuntimeError", {
  code: nodeRuntimeErrorCodeSchema,
  message: Schema.String,
  retryable: Schema.Boolean,
});

export class NodeRuntimeError extends Error {
  readonly _tag = "NodeRuntimeError";
  readonly code: NodeRuntimeErrorCode;
  readonly retryable: boolean;

  constructor(options: {
    readonly code: NodeRuntimeErrorCode;
    readonly message: string;
    readonly retryable: boolean;
  }) {
    super(options.message);
    this.name = "NodeRuntimeError";
    this.code = options.code;
    this.retryable = options.retryable;
  }
}

export const makeNodeRuntimeError = (
  code: NodeRuntimeErrorCode,
  message: string,
  retryable = false,
): NodeRuntimeError => new NodeRuntimeError({ code, message, retryable });

export const asNodeRuntimeError = (
  error: unknown,
  code: NodeRuntimeErrorCode,
  message: string,
): NodeRuntimeError =>
  error instanceof NodeRuntimeError
    ? error
    : makeNodeRuntimeError(code, message);

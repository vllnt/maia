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

/**
 * Why a Session runtime or a turn failed, as stored and shown: a protocol
 * error code and a short message Maia wrote, never vendor output.
 */
export type FailureDetail = {
  readonly code: string;
  readonly message: string;
};

const MAX_FAILURE_MESSAGE_BYTES = 256;

export class NodeRuntimeError extends Error {
  readonly _tag = "NodeRuntimeError";
  readonly code: NodeRuntimeErrorCode;
  /** What a runtime reported about the work it failed, when it said. */
  readonly failure?: FailureDetail;
  readonly retryable: boolean;

  constructor(options: {
    readonly code: NodeRuntimeErrorCode;
    readonly failure?: FailureDetail;
    readonly message: string;
    readonly retryable: boolean;
  }) {
    super(options.message);
    this.name = "NodeRuntimeError";
    this.code = options.code;
    if (options.failure !== undefined) this.failure = options.failure;
    this.retryable = options.retryable;
  }
}

const boundedMessage = (message: string): string => {
  const encoded = Buffer.from(message, "utf8");
  if (encoded.byteLength <= MAX_FAILURE_MESSAGE_BYTES) return message;
  return `${encoded
    .subarray(0, MAX_FAILURE_MESSAGE_BYTES - 3)
    .toString("utf8")
    .replace(/\uFFFD+$/u, "")}...`;
};

/**
 * The failure to record for an error: what the runtime reported, or the
 * error's own code and message, which already cross the API as Maia wrote
 * them. Maia cuts the message to 256 bytes.
 */
export const failureDetailOf = (error: NodeRuntimeError): FailureDetail => {
  const detail = error.failure ?? { code: error.code, message: error.message };
  return {
    code: detail.code,
    message: boundedMessage(
      detail.message.length > 0 ? detail.message : detail.code,
    ),
  };
};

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

import {
  ADOPTION_REFUSED_ERROR_CODE,
  ALREADY_ADOPTED_ERROR_CODE,
  APPROVAL_ERROR_CODES,
  BOARD_ERROR_CODES,
  BROWSER_ERROR_CODES,
  EXECUTOR_HOST_ERROR_CODES,
  type FailureDetail,
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  HOLD_ADMISSION_ERROR_CODE,
  HOST_AUTHORITY_DISABLED_ERROR_CODE,
  INBOX_POST_LIMIT_ERROR_CODE,
  INTERACTION_EXPIRED_ERROR_CODE,
  MANAGER_EXISTS_ERROR_CODE,
  PORT_LEASE_ERROR_CODES,
  PROJECT_PAGE_ERROR_CODES,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
  type ProtocolError,
  REMOTE_NODE_ERROR_CODES,
  ROUTINE_ERROR_CODES,
  RUN_LEDGER_ERROR_CODES,
  SECRET_ERROR_CODES,
  SESSION_COMMAND_REFUSED_ERROR_CODE,
  SESSION_DEFAULT_STALE_ERROR_CODE,
  SESSION_DETACHED_ERROR_CODE,
  SESSION_GUARD_ERROR_CODES,
  SESSION_MESSAGE_CROSS_PROJECT_ERROR_CODE,
  SESSION_PAUSED_ERROR_CODE,
  SESSION_READ_ONLY_ERROR_CODE,
  SESSION_RESUME_REFUSED_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
  SESSION_SPAWN_CAP_ERROR_CODES,
  SESSION_SPAWN_WIDER_ERROR_CODE,
  TEAM_WORKSPACE_BOOTSTRAP_ERROR_CODES,
  TERMINAL_PROGRAM_NOT_ADMITTED_ERROR_CODE,
  TRIGGER_ERROR_CODES,
  TURN_ERROR_CODES,
} from "@maiaos/protocol";
import { Schema } from "effect";

export const nodeRuntimeErrorCodeSchema = Schema.Literals([
  ADOPTION_REFUSED_ERROR_CODE,
  ALREADY_ADOPTED_ERROR_CODE,
  "already_running",
  ...APPROVAL_ERROR_CODES,
  "authentication_failed",
  ...BOARD_ERROR_CODES,
  ...BROWSER_ERROR_CODES,
  "command_not_implemented",
  "configuration_ambiguous",
  "configuration_conflict",
  "configuration_invalid",
  "configuration_recovery_required",
  "configuration_write_failed",
  "deadline_exceeded",
  EXECUTOR_HOST_ERROR_CODES.bubblewrap,
  EXECUTOR_HOST_ERROR_CODES.readDenials,
  EXECUTOR_HOST_ERROR_CODES.socat,
  EXECUTOR_HOST_ERROR_CODES.userNamespaces,
  "frame_invalid",
  "frame_too_large",
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  HOLD_ADMISSION_ERROR_CODE,
  HOST_AUTHORITY_DISABLED_ERROR_CODE,
  INBOX_POST_LIMIT_ERROR_CODE,
  "internal_error",
  INTERACTION_EXPIRED_ERROR_CODE,
  MANAGER_EXISTS_ERROR_CODE,
  "mailbox_saturated",
  "native_resume_unavailable",
  "node_running",
  "outcome_unknown",
  "path_invalid",
  ...PORT_LEASE_ERROR_CODES,
  ...PROJECT_PAGE_ERROR_CODES,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
  ...REMOTE_NODE_ERROR_CODES,
  "release_failed",
  "release_refused",
  "resource_cleanup_failed",
  ...RUN_LEDGER_ERROR_CODES,
  "repository_invalid",
  "repository_unavailable",
  "resource_not_found",
  ...ROUTINE_ERROR_CODES,
  ...SECRET_ERROR_CODES,
  SESSION_COMMAND_REFUSED_ERROR_CODE,
  SESSION_DEFAULT_STALE_ERROR_CODE,
  SESSION_DETACHED_ERROR_CODE,
  SESSION_MESSAGE_CROSS_PROJECT_ERROR_CODE,
  SESSION_PAUSED_ERROR_CODE,
  SESSION_READ_ONLY_ERROR_CODE,
  SESSION_RESUME_REFUSED_ERROR_CODES.archived,
  SESSION_RESUME_REFUSED_ERROR_CODES.harness,
  SESSION_ROLE_DENIED_ERROR_CODE,
  SESSION_SPAWN_WIDER_ERROR_CODE,
  SESSION_SPAWN_CAP_ERROR_CODES.concurrency,
  SESSION_SPAWN_CAP_ERROR_CODES.depth,
  SESSION_SPAWN_CAP_ERROR_CODES.fanOut,
  "saturated",
  SESSION_GUARD_ERROR_CODES.maxDepth,
  SESSION_GUARD_ERROR_CODES.maxLeasesPerSession,
  SESSION_GUARD_ERROR_CODES.maxLiveChildren,
  SESSION_GUARD_ERROR_CODES.maxMessagesPerMinute,
  "storage_conflict",
  "storage_corrupt",
  "storage_failed",
  "storage_incompatible",
  "transport_failed",
  ...TEAM_WORKSPACE_BOOTSTRAP_ERROR_CODES,
  TERMINAL_PROGRAM_NOT_ADMITTED_ERROR_CODE,
  ...TRIGGER_ERROR_CODES,
  ...TURN_ERROR_CODES,
]);

export type NodeRuntimeErrorCode = typeof nodeRuntimeErrorCodeSchema.Type;

export const nodeRuntimeErrorSchema = Schema.TaggedStruct("NodeRuntimeError", {
  code: nodeRuntimeErrorCodeSchema,
  message: Schema.String,
  retryable: Schema.Boolean,
});

const MAX_FAILURE_MESSAGE_BYTES = 256;

/** What a `saturated` refusal says is full: the Node's request slots, an account or the host. */
export type SaturationKind = NonNullable<ProtocolError["saturation"]>;

/** The headroom a `host` refusal says the machine is short of. */
type SaturatedResource = NonNullable<ProtocolError["resource"]>;

/** A reading and the limit the Node set for it, on a refusal with a numeric limit. */
type RefusedLimit = { readonly measured: number; readonly required: number };

export class NodeRuntimeError extends Error {
  readonly _tag = "NodeRuntimeError";
  readonly code: NodeRuntimeErrorCode;
  /** What a runtime reported about the work it failed, when it said. */
  readonly failure?: FailureDetail;
  /** The figures of the limit that refuses; a placement read names them, the error envelope keeps them in the message. */
  readonly limit?: RefusedLimit;
  /** True when the runtime's process ended, as opposed to a runtime error. */
  readonly processExit?: true;
  /** The headroom the machine is short of, on a `host` refusal. */
  readonly resource?: SaturatedResource;
  readonly retryable: boolean;
  /** What is full, on a `saturated` refusal that knows. */
  readonly saturation?: SaturationKind;
  /** A harness identified a provider usage limit for this turn. */
  readonly usageLimit?: ProviderUsageLimit;

  constructor(options: {
    readonly code: NodeRuntimeErrorCode;
    readonly failure?: FailureDetail;
    readonly limit?: RefusedLimit;
    readonly message: string;
    readonly processExit?: true;
    readonly resource?: SaturatedResource;
    readonly retryable: boolean;
    readonly saturation?: SaturationKind;
    readonly usageLimit?: ProviderUsageLimit;
  }) {
    super(options.message);
    this.name = "NodeRuntimeError";
    this.code = options.code;
    if (options.failure !== undefined) this.failure = options.failure;
    if (options.limit !== undefined) this.limit = options.limit;
    if (options.processExit === true) this.processExit = true;
    if (options.resource !== undefined) this.resource = options.resource;
    this.retryable = options.retryable;
    if (options.saturation !== undefined) this.saturation = options.saturation;
    if (options.usageLimit !== undefined) this.usageLimit = options.usageLimit;
  }
}

export type ProviderUsageLimit = {
  readonly replayable: boolean;
  readonly resetAt?: string;
};

export const makeProviderUsageLimitError = (
  provider: "claude" | "codex",
  usageLimit: ProviderUsageLimit,
): NodeRuntimeError =>
  new NodeRuntimeError({
    code: "saturated",
    message:
      provider === "claude"
        ? "The Claude account reached its usage limit."
        : "The Codex account reached its usage limit.",
    retryable: true,
    saturation: "account",
    usageLimit,
  });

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

/** A runtime whose process ended, whatever the cause; a stop is one cause. */
export const makeProcessExitError = (message: string): NodeRuntimeError =>
  new NodeRuntimeError({
    code: "transport_failed",
    message,
    processExit: true,
    retryable: false,
  });

const TRANSIENT_FAILURE_CODES = new Set<NodeRuntimeErrorCode>([
  "deadline_exceeded",
  "frame_invalid",
  "frame_too_large",
  "outcome_unknown",
  "saturated",
  "transport_failed",
]);

/**
 * Whether doing the same work again can succeed: the runtime's process ended,
 * or its transport failed or ran out of room. Authorization, configuration and
 * protocol errors are not transient.
 */
export const isTransientRuntimeFailure = (error: NodeRuntimeError): boolean =>
  error.processExit === true || TRANSIENT_FAILURE_CODES.has(error.code);

/**
 * A build refuses data it cannot read without changing it: `newer` data was
 * written by a later schema, `diverged` data by a migration history this build
 * does not share. Both schema numbers are in the message, and retrying with the
 * same build fails the same way.
 */
export const makeStorageIncompatibleError = (input: {
  readonly databaseSchemaVersion: number;
  readonly reason: "diverged" | "newer";
  readonly supportedSchemaVersion: number;
}): NodeRuntimeError => {
  const databaseSchema = `schema ${String(input.databaseSchemaVersion)}`;
  const supportedSchema = `schema ${String(input.supportedSchemaVersion)}`;
  return makeNodeRuntimeError(
    "storage_incompatible",
    input.reason === "newer"
      ? `The Maia database is at ${databaseSchema}, newer than this executable's ${supportedSchema}. Run a Maia build that supports ${databaseSchema}.`
      : `The Maia database migration history (${databaseSchema}) differs from this executable's (${supportedSchema}). Run the Maia build that wrote it.`,
  );
};

type Saturated =
  Exclude<SaturationKind, "host"> | { readonly host: SaturatedResource };

const saturationFields = (saturation: Saturated) =>
  typeof saturation === "string"
    ? { saturation }
    : { resource: saturation.host, saturation: "host" as const };

/**
 * A retryable `saturated` refusal that names what is full: `admission`, the
 * Node's request slots, frees within moments, so a client may retry at once;
 * `account`, an account's Session slots or vendor limit, holds until a
 * Session ends or the limit resets; `{ host }`, the machine's headroom of
 * that resource, holds until the machine frees it; `undefined`, the Node's
 * own Session limit, which the protocol gives no kind. `limit` holds the
 * figures of a numeric limit.
 */
export const makeSaturatedError = (
  saturation: Saturated | undefined,
  message: string,
  limit?: RefusedLimit,
): NodeRuntimeError =>
  new NodeRuntimeError({
    code: "saturated",
    message,
    retryable: true,
    ...(limit === undefined ? {} : { limit }),
    ...(saturation === undefined ? {} : saturationFields(saturation)),
  });

/** The protocol error a client reads for a Node error, `saturation` and `resource` included. */
export const toProtocolError = (error: NodeRuntimeError): ProtocolError => ({
  code: error.code,
  message: error.message,
  ...(error.resource === undefined ? {} : { resource: error.resource }),
  retryable: error.retryable,
  ...(error.saturation === undefined ? {} : { saturation: error.saturation }),
});

export const asNodeRuntimeError = (
  error: unknown,
  code: NodeRuntimeErrorCode,
  message: string,
): NodeRuntimeError =>
  error instanceof NodeRuntimeError
    ? error
    : makeNodeRuntimeError(code, message);

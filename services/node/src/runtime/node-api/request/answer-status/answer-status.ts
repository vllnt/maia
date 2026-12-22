import {
  ALREADY_ADOPTED_ERROR_CODE,
  BOARD_ERROR_CODES,
  EXECUTOR_HOST_ERROR_CODES,
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  HOST_AUTHORITY_DISABLED_ERROR_CODE,
  MANAGER_EXISTS_ERROR_CODE,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
  ROUTINE_ERROR_CODES,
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
  TERMINAL_PROGRAM_NOT_ADMITTED_ERROR_CODE,
} from "@maiaos/protocol";
import { Cause, Clock, Effect } from "effect";

import type { NodeRuntimeError } from "../../../errors/index.js";

import type { ParsedRequest } from "./parse.js";

/**
 * The status of each typed refusal of a board read or change: an answer,
 * never a server fault. A stale revision, a task in the wrong state, a lost
 * claim, a task kept for another keeper or a Run ledger's task, and a claim
 * with nothing ready, answer the board's state (409); a message, plan or
 * needs change that breaks the board's bounds or graph is input the Node
 * cannot process (422). A new board code must name its status here.
 */
const BOARD_STATUS: Readonly<
  Record<(typeof BOARD_ERROR_CODES)[number], number>
> = {
  ["board_ledger_owned"]: 409,
  ["board_limit_exceeded"]: 422,
  ["board_needs_invalid"]: 422,
  ["board_no_ready_task"]: 409,
  ["board_plan_invalid"]: 422,
  ["board_revision_conflict"]: 409,
  ["board_state_conflict"]: 409,
  ["board_task_assigned"]: 409,
  ["claim_lost"]: 409,
};

/**
 * The status of each typed refusal of a routine create, edit or run: an
 * answer, never a server fault. A new routine code must name its status here.
 */
const ROUTINE_STATUS: Readonly<
  Record<(typeof ROUTINE_ERROR_CODES)[number], number>
> = {
  ["agent_disabled"]: 409,
  ["connection_disabled"]: 409,
  ["home_session_unavailable"]: 409,
  ["routine_busy"]: 429,
  ["routine_event_unknown"]: 422,
  ["routine_interval_too_short"]: 422,
  ["routine_limit_reached"]: 429,
  ["routine_not_active"]: 409,
  ["routine_schedule_invalid"]: 422,
  ["routine_trigger_limit_reached"]: 429,
};

/**
 * The HTTP status of each error an operation can answer with. A code
 * missing here is a server fault and answers 500.
 */
const STATUS_CODES = new Map<NodeRuntimeError["code"], number>([
  ["approval_closed", 409],
  ["approval_expired", 409],
  ["approval_pending_limit", 429],
  ["approval_request_changed", 409],
  ["authentication_failed", 401],
  ["browser_action_failed", 422],
  ["browser_limit_reached", 429],
  ["browser_navigation_blocked", 403],
  ["browser_not_installed", 503],
  ["browser_not_open", 409],
  ["browser_ref_not_found", 409],
  ["browser_unavailable", 503],
  ["command_not_implemented", 404],
  // A request the Node understood and refuses for the state of its target,
  // such as a diff of a Session that has no worktree: never a server fault.
  ["configuration_invalid", 409],
  ["deadline_exceeded", 504],
  ["frame_invalid", 400],
  ["frame_too_large", 413],
  ["inbox_post_limit", 429],
  ["resource_not_found", 404],
  ["saturated", 429],
  ["secret_already_set", 409],
  ["secret_answer_refused", 422],
  ["secret_not_set", 404],
  ["secret_origin_refused", 422],
  ["secret_preview_changed", 409],
  ["secret_preview_expired", 409],
  ["secret_reference_invalid", 409],
  ["secret_request_limit", 429],
  ["secret_session_refused", 403],
  ["secret_unbound", 409],
  ["storage_conflict", 409],
  ["turn_attachment_refused", 422],
  ["turn_not_queued", 409],
  ["turn_queue_full", 429],
  [ALREADY_ADOPTED_ERROR_CODE, 409],
  [GOAL_BUDGET_EXHAUSTED_ERROR_CODE, 409],
  [HOST_AUTHORITY_DISABLED_ERROR_CODE, 403],
  [MANAGER_EXISTS_ERROR_CODE, 409],
  [PROTOCOL_INCOMPATIBLE_ERROR_CODE, 426],
  [SESSION_COMMAND_REFUSED_ERROR_CODE, 403],
  [SESSION_DEFAULT_STALE_ERROR_CODE, 409],
  [SESSION_DETACHED_ERROR_CODE, 409],
  [SESSION_GUARD_ERROR_CODES.maxDepth, 429],
  [SESSION_GUARD_ERROR_CODES.maxLeasesPerSession, 429],
  [SESSION_GUARD_ERROR_CODES.maxLiveChildren, 429],
  [SESSION_GUARD_ERROR_CODES.maxMessagesPerMinute, 429],
  [SESSION_MESSAGE_CROSS_PROJECT_ERROR_CODE, 403],
  [SESSION_PAUSED_ERROR_CODE, 409],
  [SESSION_READ_ONLY_ERROR_CODE, 409],
  [SESSION_RESUME_REFUSED_ERROR_CODES.archived, 409],
  [SESSION_RESUME_REFUSED_ERROR_CODES.harness, 409],
  [SESSION_ROLE_DENIED_ERROR_CODE, 403],
  [SESSION_SPAWN_CAP_ERROR_CODES.concurrency, 429],
  [SESSION_SPAWN_CAP_ERROR_CODES.depth, 429],
  [SESSION_SPAWN_CAP_ERROR_CODES.fanOut, 429],
  [SESSION_SPAWN_WIDER_ERROR_CODE, 403],
  [TERMINAL_PROGRAM_NOT_ADMITTED_ERROR_CODE, 403],
  ...BOARD_ERROR_CODES.map((code) => [code, BOARD_STATUS[code]] as const),
  ...ROUTINE_ERROR_CODES.map((code) => [code, ROUTINE_STATUS[code]] as const),
  // The host lacks what an executor's sandbox needs, as with a browser that
  // is not installed: unavailable until the owner fixes the host.
  ...Object.values(EXECUTOR_HOST_ERROR_CODES).map(
    (code) => [code, 503] as const,
  ),
]);

export const statusCode = (code: NodeRuntimeError["code"]): number =>
  STATUS_CODES.get(code) ?? 500;

/** The status an operation answered with, and its error code when it failed. */
export type OperationAnswer = {
  readonly code?: string;
  readonly status: number;
};

/**
 * One warning for a server fault, so the Node's own log keeps a record of
 * it (#218): an operation that answered 500, with its error code, or one
 * whose handler died (`defect`), which closes the socket with no answer. It
 * names the operation, the code, the request's message ID and the time the
 * Node took; never an input value, a credential or the error's message.
 */
const warnServerFault = (
  request: ParsedRequest,
  code: string,
  startedAt: number,
) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      Effect.logWarning(
        "maia.node.operation_internal_error",
        new Map<string, unknown>([
          ["code", code],
          ["correlationId", request.messageId],
          ["durationMs", now - startedAt],
          ["operation", request.payload.method],
        ]),
      ),
    ),
  );

/** Runs `answer`, which replies to `request`, and warns once for a 500 or a defect. */
export const withFaultWarning = <TError, TRequirements>(
  request: ParsedRequest,
  answer: Effect.Effect<OperationAnswer, TError, TRequirements>,
) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const { code, status } = yield* answer.pipe(
      Effect.onError((cause) =>
        Cause.hasDies(cause)
          ? warnServerFault(request, "defect", startedAt)
          : Effect.void,
      ),
    );
    if (status === 500)
      yield* warnServerFault(request, code ?? "unknown", startedAt);
  });

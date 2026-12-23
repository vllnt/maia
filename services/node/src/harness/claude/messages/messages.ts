import type {
  SDKMessage,
  SDKRateLimitEvent,
  SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";

import type {
  TurnCompaction,
  TurnSignalReport,
} from "../../conversation/index.js";

import { sdkNull } from "./sdk-values.js";

const MAX_KIND_LENGTH = 128;

const toolUseNames = (message: Extract<SDKMessage, { type: "assistant" }>) =>
  message.message.content.flatMap((block) =>
    block.type === "tool_use" ? [block.name] : [],
  );

/**
 * Claude's echo of a user message Maia sent, which it writes when it takes the
 * message into a loop; a tool result is no echo.
 */
export const isPromptReplay = (message: SDKMessage): boolean =>
  message.type === "user" && Reflect.get(message, "isReplay") === true;

/** Names an SDK message by type and subtype; content is never included. */
export const activityKind = (message: SDKMessage): string => {
  const kind = (() => {
    if (message.type === "stream_event") return `stream:${message.event.type}`;
    if (message.type === "assistant") {
      const tools = toolUseNames(message);
      return tools.length === 0
        ? "assistant:text"
        : `assistant:tool_use:${tools.join(",")}`;
    }
    if (message.type === "user")
      return isPromptReplay(message) ? "user:replay" : "tool_result";
    if ("subtype" in message && typeof message.subtype === "string")
      return `${message.type}:${message.subtype}`;
    return message.type;
  })();
  return kind.slice(0, MAX_KIND_LENGTH);
};

/** ISO reset time of a rejected subscription window, when Claude reports one. */
export const rejectedUntil = (event: SDKRateLimitEvent): string | undefined => {
  const info = event.rate_limit_info;
  if (info.status !== "rejected" || info.resetsAt === undefined)
    return undefined;
  const reset = new Date(info.resetsAt * 1000);
  return Number.isFinite(reset.getTime()) ? reset.toISOString() : undefined;
};

/** A typed assistant refusal needs a failed result unless the CLI marked it terminal. */
export const usageLimitSignal = (
  message: SDKMessage,
): "cleared" | "pending" | "terminal" | undefined => {
  if (message.type === "rate_limit_event") {
    if (message.rate_limit_info.status === "rejected") return "terminal";
    return message.rate_limit_info.status === "allowed" ? "cleared" : undefined;
  }
  if (message.type !== "assistant") return undefined;
  if (message.error !== "rate_limit") return "cleared";
  if (Reflect.get(message, "apiErrorIsTransient") === true) return "cleared";
  return Reflect.get(message, "apiErrorIsTransient") === false &&
    Reflect.get(message, "apiErrorStatus") === 429 &&
    Reflect.get(message, "apiErrorType") === "rate_limit_error" &&
    Reflect.get(message, "isApiErrorMessage") === true &&
    Reflect.get(message, "failedResponseHadNoToolCall") === true
    ? "terminal"
    : "pending";
};

const isToolAction = (block: { readonly type: string }): boolean =>
  ["mcp_tool_use", "server_tool_use", "tool_use"].includes(block.type);

/** A tool can have taken effect before the request ran out of usage. */
export const startedTool = (message: SDKMessage): boolean =>
  (message.type === "assistant" &&
    message.message.content.some(isToolAction)) ||
  (message.type === "stream_event" &&
    message.event.type === "content_block_start" &&
    isToolAction(message.event.content_block));

export type TurnOutcome =
  | {
      readonly costUsd: number;
      readonly kind: "completed";
      readonly text: string;
    }
  | {
      readonly kind: "failed";
      readonly reason: "error" | "interrupted" | "limited";
    };

/** Settles one turn from its result message and what the worker saw before it. */
export const turnOutcome = (
  result: SDKResultMessage,
  seen: { readonly interrupted: boolean; readonly limited: boolean },
): TurnOutcome => {
  if (result.subtype === "success" && !result.is_error)
    return {
      costUsd: result.total_cost_usd,
      kind: "completed",
      text: result.result,
    };
  if (seen.interrupted) return { kind: "failed", reason: "interrupted" };
  const limitCapable =
    result.subtype === "success" || result.subtype === "error_during_execution";
  const responseStatus = Reflect.get(result, "api_error_status");
  const limited =
    limitCapable &&
    (typeof responseStatus === "number"
      ? responseStatus === 429
      : seen.limited);
  return { kind: "failed", reason: limited ? "limited" : "error" };
};

const unreadable = (name: string): TurnSignalReport => ({
  name,
  set: "unknown",
});

const tokenCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;

/**
 * What a compact boundary says of its compaction: why it ran and the
 * context's tokens before and after, each where Claude Code reports it; `true`
 * alone when it names no trigger this version reads.
 */
const compactionOf = (
  message: Extract<SDKMessage, { subtype: "compact_boundary" }>,
): true | TurnCompaction => {
  const metadata: unknown = message.compact_metadata;
  if (typeof metadata !== "object" || metadata === null) return true;
  const trigger: unknown = Reflect.get(metadata, "trigger");
  if (trigger !== "auto" && trigger !== "manual") return true;
  const tokensBefore = tokenCount(Reflect.get(metadata, "pre_tokens"));
  const tokensAfter = tokenCount(Reflect.get(metadata, "post_tokens"));
  return {
    trigger,
    ...(tokensBefore === undefined ? {} : { tokensBefore }),
    ...(tokensAfter === undefined ? {} : { tokensAfter }),
  };
};

const systemSignal = (
  message: Extract<SDKMessage, { type: "system" }>,
): TurnSignalReport | undefined => {
  if (message.subtype === "compact_boundary")
    return { clear: "compacting", compacted: compactionOf(message) };
  if (message.subtype === "api_retry")
    return message.error_status === 429 ? { set: "rate_limited" } : undefined;
  if (message.subtype !== "status") return undefined;
  if (message.status === "compacting") return { set: "compacting" };
  return message.status === "requesting" || message.status === sdkNull
    ? { clear: "compacting" }
    : unreadable(`status:${String(message.status)}`);
};

const rateLimitSignal = (
  event: SDKRateLimitEvent,
): TurnSignalReport | undefined => {
  const { status } = event.rate_limit_info;
  if (status === "rejected") return { set: "rate_limited" };
  if (status === "allowed") return { clear: "rate_limited" };
  return status === "allowed_warning"
    ? undefined
    : unreadable(`rate_limit:${String(status)}`);
};

/**
 * What a frame says about the running turn's signal, or nothing: compaction
 * starts and ends, a 429 retry or a rejected window limits the turn, and the
 * next assistant frame without an error ends a limit. A status value this
 * version cannot read maps to `unknown`, with its name.
 */
export const claudeSignal = (
  message: SDKMessage,
): TurnSignalReport | undefined => {
  if (message.type === "system") return systemSignal(message);
  if (message.type === "rate_limit_event") return rateLimitSignal(message);
  return message.type === "assistant" && message.error === undefined
    ? { clear: "rate_limited" }
    : undefined;
};

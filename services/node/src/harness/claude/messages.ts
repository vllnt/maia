import type {
  SDKMessage,
  SDKRateLimitEvent,
  SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";

const MAX_KIND_LENGTH = 128;

const toolUseNames = (message: Extract<SDKMessage, { type: "assistant" }>) =>
  message.message.content.flatMap((block) =>
    block.type === "tool_use" ? [block.name] : [],
  );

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
    if (message.type === "user") return "tool_result";
    if ("subtype" in message && typeof message.subtype === "string")
      return `${message.type}:${message.subtype}`;
    return message.type;
  })();
  return kind.slice(0, MAX_KIND_LENGTH);
};

/** ISO reset time of a rejected subscription window, when Claude reports one. */
export const rejectedUntil = (event: SDKRateLimitEvent): string | undefined => {
  const info = event.rate_limit_info;
  if (info.status !== "rejected" || info.resetsAt === undefined) return;
  return new Date(info.resetsAt * 1000).toISOString();
};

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
  const limited =
    seen.limited ||
    ("api_error_status" in result && result.api_error_status === 429);
  return { kind: "failed", reason: limited ? "limited" : "error" };
};

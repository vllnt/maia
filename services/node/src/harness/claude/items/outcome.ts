import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SessionItem, TurnTokenUsage } from "@maiaos/protocol";
import { Predicate } from "effect";

import type { ResultMessage } from "./tools.js";

/** A token count Claude reported; undefined when it reported none. */
const reported = (usage: unknown, name: string): number | undefined => {
  const value = Predicate.isObject(usage)
    ? Reflect.get(usage, name)
    : undefined;
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.round(value))
    : undefined;
};

/** A token count Claude reported, or zero; the adapter never throws. */
const tokens = (usage: unknown, name: string): number =>
  reported(usage, name) ?? 0;

/**
 * Claude reports input tokens without its cache reads and writes; the
 * vocabulary, like Codex, counts them in. Thinking tokens are part of output.
 */
const usageTokens = (usage: unknown) => {
  const cached = tokens(usage, "cache_read_input_tokens");
  const input =
    tokens(usage, "input_tokens") +
    tokens(usage, "cache_creation_input_tokens") +
    cached;
  const output = tokens(usage, "output_tokens");
  return {
    cachedInputTokens: cached,
    inputTokens: input,
    outputTokens: output,
    reasoningOutputTokens: 0,
    totalTokens: input + output,
  };
};

/** The result's `num_turns`: the model round-trips within one turn, when reported. */
const modelCalls = (result: ResultMessage) => {
  const count: unknown = Reflect.get(result, "num_turns");
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
    ? { modelCallCount: count }
    : {};
};

/** The input tokens of one main-thread model call, by how Claude counts them. */
type CallInput = {
  readonly cacheCreation: number;
  readonly cacheRead: number;
  readonly input: number;
};

/** One main-thread model call: Claude's message, its model and input tokens. */
export type ClaudeModelCall = CallInput & {
  /** A `message_delta` reported input counts, which later snapshots do not override. */
  readonly corrected: boolean;
  readonly id: string;
  readonly model: string;
};

const INPUT_FIELDS = [
  "cache_creation_input_tokens",
  "cache_read_input_tokens",
  "input_tokens",
] as const;

/** The call's counts with the fields this usage reports; the rest stay as they were. */
const callInput = (usage: unknown, base?: CallInput): CallInput => ({
  cacheCreation:
    reported(usage, "cache_creation_input_tokens") ?? base?.cacheCreation ?? 0,
  cacheRead: reported(usage, "cache_read_input_tokens") ?? base?.cacheRead ?? 0,
  input: reported(usage, "input_tokens") ?? base?.input ?? 0,
});

/**
 * A message's model call from its start or an assistant frame: a snapshot
 * that sets the counts, unless a `message_delta` of the same message already
 * corrected them.
 */
const callOf = (
  message: { readonly id?: unknown; readonly model?: unknown; usage?: unknown },
  previous?: ClaudeModelCall,
): ClaudeModelCall | undefined => {
  const { id, model, usage } = message;
  if (typeof id !== "string" || typeof model !== "string") return previous;
  if (!Predicate.isObject(usage)) return previous;
  if (previous?.id === id && previous.corrected) return previous;
  return { ...callInput(usage), corrected: false, id, model };
};

/** A `message_delta`'s usage is the message's final count: it replaces the earlier values it reports. */
const correctedCall = (
  previous: ClaudeModelCall,
  usage: unknown,
): ClaudeModelCall => ({
  ...previous,
  ...callInput(usage, previous),
  corrected:
    previous.corrected ||
    INPUT_FIELDS.some((name) => reported(usage, name) !== undefined),
});

/**
 * The main thread's current model call after this message: a stream start or
 * an assistant frame sets its model and input, and a later `message_delta`
 * replaces the counts it reports. A subagent's message, or any other, leaves
 * the call unchanged. The turn's last such call is the context in use.
 */
export const claudeModelCall = (
  message: SDKMessage,
  previous?: ClaudeModelCall,
): ClaudeModelCall | undefined => {
  if (Reflect.get(message, "parent_tool_use_id") !== null) return previous;
  if (message.type === "assistant") return callOf(message.message, previous);
  if (message.type !== "stream_event") return previous;
  const { event } = message;
  if (event.type === "message_start") return callOf(event.message, previous);
  return event.type === "message_delta" && previous !== undefined
    ? correctedCall(previous, event.usage)
    : previous;
};

/**
 * The turn's context in use and the window of the model that ran it. Claude
 * keys `modelUsage` by model; a call whose model has no usable window, or no
 * call at all, reports no context rather than a guess.
 */
const claudeContext = (result: ResultMessage, call?: ClaudeModelCall) => {
  const models: unknown = Reflect.get(result, "modelUsage");
  const entry: unknown =
    call !== undefined && Predicate.isObject(models)
      ? Reflect.get(models, call.model)
      : undefined;
  const window = tokens(entry, "contextWindow");
  return call === undefined || window === 0
    ? {}
    : {
        contextTokens: call.input + call.cacheCreation + call.cacheRead,
        contextWindow: window,
      };
};

/** The tokens Claude wrote to its prompt cache, kept apart; none when it reported none. */
const cacheWrites = (usage: unknown) => {
  const written = reported(usage, "cache_creation_input_tokens");
  return written === undefined ? {} : { cacheWriteTokens: written };
};

/** A turn's tokens, context and model calls from its result; nothing without usage. */
export const claudeTurnUsage = (
  result: ResultMessage,
  lastCall?: ClaudeModelCall,
): TurnTokenUsage | undefined => {
  const usage: unknown = Reflect.get(result, "usage");
  return Predicate.isObject(usage)
    ? {
        ...usageTokens(usage),
        ...cacheWrites(usage),
        ...modelCalls(result),
        ...claudeContext(result, lastCall),
      }
    : undefined;
};

export const usageItem = (result: ResultMessage): SessionItem => ({
  kind: "usage",
  ...usageTokens(Reflect.get(result, "usage")),
  ...modelCalls(result),
});

const ACCOUNT_REFUSED =
  "Claude refused the account: check its sign-in, plan and billing.";

const INVALID_REQUEST = "Claude's API refused the request as invalid.";

export const MODEL_REJECTED =
  "Claude's API does not serve the Session's model.";

const OVERLOADED = "Claude's API is overloaded or unavailable.";

const RATE_LIMITED = "Claude's API rate limit was reached.";

const UNRECOGNISED = "Claude reported an error Maia does not recognise.";

/**
 * Claude's API error classes, by the SDK's name or the HTTP status, in
 * Maia's words. Claude's own error text can echo a key, so no item keeps it.
 */
const API_ERRORS = new Map<unknown, string>([
  [400, INVALID_REQUEST],
  [401, ACCOUNT_REFUSED],
  [402, ACCOUNT_REFUSED],
  [403, ACCOUNT_REFUSED],
  [404, INVALID_REQUEST],
  [413, INVALID_REQUEST],
  [429, RATE_LIMITED],
  [500, OVERLOADED],
  [502, OVERLOADED],
  [503, OVERLOADED],
  [504, OVERLOADED],
  [529, OVERLOADED],
  ["account_on_hold", ACCOUNT_REFUSED],
  ["authentication_failed", ACCOUNT_REFUSED],
  ["billing_error", ACCOUNT_REFUSED],
  ["cloud_credential_error", ACCOUNT_REFUSED],
  ["invalid_request", INVALID_REQUEST],
  ["model_not_found", MODEL_REJECTED],
  ["oauth_org_not_allowed", ACCOUNT_REFUSED],
  ["overloaded", OVERLOADED],
  ["rate_limit", RATE_LIMITED],
  ["server_error", OVERLOADED],
  ["verification_required", ACCOUNT_REFUSED],
]);

/** A result's error subtype in Maia's words. */
const RESULT_ERRORS = new Map<unknown, string>([
  ["error_during_execution", "Claude Code failed during the turn."],
  ["error_max_budget_usd", "Claude reached the turn's budget."],
  [
    "error_max_structured_output_retries",
    "Claude could not produce the required structured output.",
  ],
  ["error_max_turns", "Claude reached the turn's limit of model calls."],
]);

/** A retry count of at most three digits; `?` for any other value. */
const retryCount = (value: unknown) =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 999
    ? String(value)
    : "?";

export const retryError = (message: Extract<SDKMessage, { type: "system" }>) =>
  `${
    API_ERRORS.get(Reflect.get(message, "error")) ??
    API_ERRORS.get(Reflect.get(message, "error_status")) ??
    UNRECOGNISED
  } Retry ${retryCount(Reflect.get(message, "attempt"))} of ${retryCount(Reflect.get(message, "max_retries"))}.`;

/**
 * The turn's error: the result's own HTTP status or subtype first, then the
 * API error an answer of the turn stood in for.
 */
export const resultError = (
  result: ResultMessage,
  apiError: unknown,
): string | undefined =>
  result.subtype === "success" && !result.is_error
    ? undefined
    : (API_ERRORS.get(Reflect.get(result, "api_error_status")) ??
      RESULT_ERRORS.get(result.subtype) ??
      API_ERRORS.get(apiError) ??
      UNRECOGNISED);

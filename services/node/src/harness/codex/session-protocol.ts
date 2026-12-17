import { type FailureDetail, isTextTurnAttachment } from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import {
  type AttachedFile,
  attachmentText,
} from "../../attachment-text/index.js";
import { compareVersions, isVersion } from "../../connection/version/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** The oldest app-server release whose thread/turn protocol Maia qualified. */
export const MINIMUM_CODEX_SESSION_VERSION = [0, 153, 0] as const;

const decodeWith =
  <TValue>(schema: Schema.Codec<TValue>) =>
  (value: unknown): TValue | undefined => {
    const decoded = Schema.decodeUnknownOption(schema)(value);
    return decoded._tag === "Some" ? decoded.value : undefined;
  };

const initializeSchema = Schema.Struct({ userAgent: Schema.String });
const accountSchema = Schema.Struct({
  account: Schema.NullOr(Schema.Unknown),
  requiresOpenaiAuth: Schema.Boolean,
});
const threadSchema = Schema.Struct({
  sandbox: Schema.Struct({ type: Schema.String }),
  thread: Schema.Struct({ id: Schema.String }),
});

const threadSettingsSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  reasoningEffort: Schema.optional(Schema.NullOr(Schema.String)),
});

export const codexThreadSettings = decodeWith(threadSettingsSchema);

/** Sandbox policies Codex confines a sandboxed Session's commands with. */
const CONFINED_SANDBOXES: ReadonlySet<string> = new Set([
  "readOnly",
  "workspaceWrite",
]);
const codexErrorSchema = Schema.Struct({
  codexErrorInfo: Schema.optional(Schema.Unknown),
  message: Schema.optional(Schema.String),
});
const turnSchema = Schema.Struct({
  turn: Schema.Struct({
    error: Schema.optional(Schema.NullOr(codexErrorSchema)),
    id: Schema.String,
    status: Schema.Literals([
      "completed",
      "failed",
      "inProgress",
      "interrupted",
    ]),
  }),
});
const itemSchema = Schema.Struct({
  item: Schema.Struct({
    text: Schema.optional(Schema.String),
    type: Schema.String,
  }),
});
const errorSchema = Schema.Struct({
  error: codexErrorSchema,
  willRetry: Schema.optional(Schema.Boolean),
});
const windowSchema = Schema.NullOr(
  Schema.Struct({
    resetsAt: Schema.NullOr(Schema.Number),
    usedPercent: Schema.Number,
  }),
);
const limitsSchema = Schema.Struct({
  rateLimits: Schema.Struct({
    primary: Schema.optional(windowSchema),
    secondary: Schema.optional(windowSchema),
  }),
});

const invalid = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("frame_invalid", message);

/**
 * Whether a Codex version reaches the oldest app-server protocol Maia
 * qualified, by SemVer 2.0.0 precedence: a prerelease of that version ranks
 * below it, and a version that is not SemVer never reaches it.
 */
export const isSupportedCodexVersion = (version: string): boolean =>
  (compareVersions(version, MINIMUM_CODEX_SESSION_VERSION.join(".")) ?? -1) >=
  0;

/** The refusal of a Codex older than the oldest qualified app-server protocol. */
export const unsupportedCodexVersion = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `Codex is older than ${MINIMUM_CODEX_SESSION_VERSION.join(".")}, the oldest app-server protocol Maia qualified.`,
  );

/**
 * Codex's version from its user agent: the whole token after `maia_node/`,
 * read as SemVer 2.0.0 with at most five digits a core part. The version
 * reaches failures and stored runs, so it never carries a long run of vendor
 * digits.
 */
const VERSION = /^maia_node\/([0-9A-Za-z.+-]{1,64})(?=\s|$)/u;
const BOUNDED_CORE = /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:[-+]|$)/u;

const readableVersion = (version: string | undefined) =>
  version !== undefined && BOUNDED_CORE.test(version) && isVersion(version)
    ? version
    : undefined;

export const requireSupportedCodexVersion = (
  result: unknown,
): Effect.Effect<string, NodeRuntimeError> => {
  const userAgent = decodeWith(initializeSchema)(result)?.userAgent;
  const version = readableVersion(VERSION.exec(userAgent ?? "")?.[1]);
  if (version === undefined)
    return Effect.fail(invalid("Codex reported no version Maia can read."));
  return isSupportedCodexVersion(version)
    ? Effect.succeed(version)
    : Effect.fail(unsupportedCodexVersion());
};

export const requireCodexAccount = (
  result: unknown,
): Effect.Effect<void, NodeRuntimeError> => {
  const account = decodeWith(accountSchema)(result);
  if (account === undefined)
    return Effect.fail(invalid("Codex returned an invalid account."));
  return account.account === null && account.requiresOpenaiAuth
    ? Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "This Codex connection is not signed in. Run 'maia connection login start <connection>'.",
        ),
      )
    : Effect.void;
};

/**
 * The thread of a sandboxed Session. Maia asks for a confined profile, and a
 * resumed or adopted thread may carry an unrestricted setting from an earlier
 * run, so a thread passes when Codex reports a confined policy and fails
 * otherwise, an unknown policy included. The policy is not compared with the
 * Session's access yet.
 */
export const codexThreadId = (
  result: unknown,
): Effect.Effect<string, NodeRuntimeError> => {
  const thread = decodeWith(threadSchema)(result);
  if (thread === undefined)
    return Effect.fail(invalid("Codex did not return a thread."));
  return CONFINED_SANDBOXES.has(thread.sandbox.type)
    ? Effect.succeed(thread.thread.id)
    : Effect.fail(
        invalid(
          "Codex opened the thread without its sandbox, which a sandboxed Session never runs without.",
        ),
      );
};

const hostThreadSchema = Schema.Struct({
  approvalPolicy: Schema.Unknown,
  sandbox: Schema.Struct({ type: Schema.String }),
  thread: Schema.Struct({ id: Schema.String }),
});

/**
 * The thread of a host-authority Session, once Codex reports the posture Maia
 * asked for: the approval policy and `dangerFullAccess`. Anything else, such
 * as a user configuration that won over the request, fails the launch.
 */
export const codexHostThreadId = (
  result: unknown,
  approvalPolicy: string,
): Effect.Effect<string, NodeRuntimeError> => {
  const thread = decodeWith(hostThreadSchema)(result);
  if (thread === undefined)
    return Effect.fail(invalid("Codex did not return a thread."));
  return thread.approvalPolicy === approvalPolicy &&
    thread.sandbox.type === "dangerFullAccess"
    ? Effect.succeed(thread.thread.id)
    : Effect.fail(
        invalid(
          `Codex did not apply the host-authority posture: expected approval policy '${approvalPolicy}' with full access.`,
        ),
      );
};

/** One attached file as Codex input: an image as a data URL, a page or drawing as its text under a header. */
const codexAttachmentInput = (attachment: AttachedFile) =>
  isTextTurnAttachment(attachment.mediaType)
    ? { text: attachmentText(attachment), type: "text" }
    : {
        type: "image",
        url: `data:${attachment.mediaType};base64,${Buffer.from(attachment.content).toString("base64")}`,
      };

/**
 * The `turn/start` input of one turn: the text, then each attached file in
 * the order the turn lists them.
 */
export const codexTurnInput = (
  message: string,
  attachments: readonly AttachedFile[] = [],
) => [
  { text: message, type: "text" },
  ...attachments.map(codexAttachmentInput),
];

export const startedCodexTurn = (result: unknown) =>
  decodeWith(turnSchema)(result)?.turn;
/** The turn a `turn/steer` response says took the input. */
export const steeredCodexTurnId = (result: unknown) =>
  decodeWith(Schema.Struct({ turnId: Schema.String }))(result)?.turnId;
export const completedCodexTurn = startedCodexTurn;
export const completedCodexItem = (parameters: unknown) =>
  decodeWith(itemSchema)(parameters)?.item;
export const isCodexUsageLimit = (parameters: unknown): boolean =>
  decodeWith(errorSchema)(parameters)?.error.codexErrorInfo ===
  "usageLimitExceeded";

type CodexFailureCode =
  | "authentication_failed"
  | "connection_failed"
  | "context_window_exceeded"
  | "model_rejected"
  | "policy_refused"
  | "provider_unavailable"
  | "rate_limited"
  | "request_rejected"
  | "runtime_failed";

type FailureWords = { readonly next?: string; readonly said: string };

/** Each class's sentence, and what to do about it where Maia knows. */
const failureMessages = new Map<CodexFailureCode, FailureWords>([
  [
    "authentication_failed",
    {
      next: "Check the Connection's sign-in or API key.",
      said: "The model provider rejected the credentials",
    },
  ],
  ["connection_failed", { said: "Codex could not reach the model provider" }],
  [
    "context_window_exceeded",
    { said: "The conversation is longer than the model's context window" },
  ],
  [
    "model_rejected",
    {
      next: "Pick a model the account serves.",
      said: "The model provider does not serve the Session's model",
    },
  ],
  [
    "policy_refused",
    { said: "The model provider refused the request under its usage policy" },
  ],
  ["provider_unavailable", { said: "The model provider is unavailable" }],
  ["rate_limited", { said: "The model provider is limiting the request rate" }],
  ["request_rejected", { said: "The model provider rejected the request" }],
  ["runtime_failed", { said: "Codex ended the turn as failed" }],
]);

const unitFailureCodes = new Map<string, CodexFailureCode>([
  ["badRequest", "request_rejected"],
  ["contextWindowExceeded", "context_window_exceeded"],
  ["cyberPolicy", "policy_refused"],
  ["internalServerError", "provider_unavailable"],
  ["misalignmentPolicyViolation", "policy_refused"],
  // Codex 0.170 names a model no provider in its configuration serves.
  ["modelNotFound", "model_rejected"],
  ["rateLimitExceeded", "rate_limited"],
  ["serverOverloaded", "provider_unavailable"],
  ["unauthorized", "authentication_failed"],
]);

const connectionVariants = new Set([
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
]);

const httpStatusSchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    httpStatusCode: Schema.optional(Schema.NullOr(Schema.Number)),
  }),
);

const statusFailureCode = (status: number): CodexFailureCode | undefined => {
  if (status === 401 || status === 403) return "authentication_failed";
  if (status === 429) return "rate_limited";
  return status >= 500 ? "provider_unavailable" : undefined;
};

/** An HTTP status, never another number Codex sends in its place. */
const realHttpStatus = (value: null | number | undefined) =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 100 &&
  value <= 599
    ? value
    : undefined;

/** `{ httpConnectionFailed: { httpStatusCode: 401 } }` and its kin. */
const variantFailure = (info: unknown) => {
  const variants = decodeWith(httpStatusSchema)(info);
  const [name, detail] = Object.entries(variants ?? {})[0] ?? [];
  if (name === undefined || !connectionVariants.has(name)) return;
  const status = realHttpStatus(detail?.httpStatusCode);
  return {
    code:
      (status === undefined ? undefined : statusFailureCode(status)) ??
      ("connection_failed" as const),
    status,
  };
};

/** Codex names some provider refusals, such as a 401, in its text alone. */
const statusInText = (message: string | undefined): number | undefined => {
  const match = /\b(401|403|429)\b/u.exec(message ?? "");
  return match === null ? undefined : Number(match[1]);
};

/** Codex's structured error class, without reading its text. */
const structuredFailure = (info: unknown) => {
  const unit =
    typeof info === "string" ? unitFailureCodes.get(info) : undefined;
  return unit === undefined
    ? variantFailure(info)
    : { code: unit, status: undefined };
};

/**
 * Codex names a model the provider does not serve in its text alone; Maia
 * reads whether it does and never keeps the text.
 */
const MODEL_REFUSAL =
  /model_not_found|\bmodel\b[^\n]{0,200}?\b(?:not (?:found|supported)|does not exist|unsupported)\b/iu;

const classify = (error: typeof codexErrorSchema.Type) => {
  const structured = structuredFailure(error.codexErrorInfo);
  if (
    (structured === undefined || structured.code === "request_rejected") &&
    MODEL_REFUSAL.test(error.message ?? "")
  )
    return { code: "model_rejected" as const, status: undefined };
  if (structured !== undefined) return structured;
  const status = statusInText(error.message);
  return {
    code:
      (status === undefined ? undefined : statusFailureCode(status)) ??
      ("runtime_failed" as const),
    status,
  };
};

/** A model id, cut so the sentence that names it fits a failure message. */
const shownModel = (model: string) =>
  model.length > 64 ? `${model.slice(0, 63)}…` : model;

/**
 * Why Codex failed a turn, in Maia's words: the class of the error and its
 * HTTP status, never the provider's text, which can echo a key fragment. The
 * message names a refused model the Session chose.
 */
export const codexFailureDetail = (
  error: null | typeof codexErrorSchema.Type | undefined,
  model?: string,
): FailureDetail => {
  const { code, status } =
    error === undefined || error === null
      ? { code: "runtime_failed" as const, status: undefined }
      : classify(error);
  const words = failureMessages.get(code) ?? {
    said: "Codex ended the turn as failed",
  };
  const { next, said } =
    code === "model_rejected" && model !== undefined
      ? {
          ...words,
          said: `The model provider does not serve model '${shownModel(model)}'`,
        }
      : words;
  const httpStatus = status === undefined ? "" : ` (HTTP ${String(status)})`;
  return {
    code,
    message: `${said}${httpStatus}.${next === undefined ? "" : ` ${next}`}`,
  };
};

/**
 * An `error` notification: whether Codex retries, why it failed, and whether
 * Codex's structured error class, not its text, says the provider refused
 * the credential.
 */
export const codexErrorNotification = (parameters: unknown, model?: string) => {
  const decoded = decodeWith(errorSchema)(parameters);
  if (decoded === undefined) return;
  return {
    failure: codexFailureDetail(decoded.error, model),
    refusedCredential:
      structuredFailure(decoded.error.codexErrorInfo)?.code ===
      "authentication_failed",
    willRetry: decoded.willRetry ?? false,
  };
};

const notificationTurnSchema = Schema.Struct({
  turnId: Schema.optional(Schema.String),
});

/** The Codex turn a notification belongs to, when it names one. */
export const codexNotificationTurnId = (parameters: unknown) =>
  decodeWith(notificationTurnSchema)(parameters)?.turnId;

/** The latest reset among exhausted windows, from `account/rateLimits/read`. */
export const codexLimitResetAt = (result: unknown): string | undefined => {
  const limits = decodeWith(limitsSchema)(result)?.rateLimits;
  const resets = [limits?.primary, limits?.secondary].flatMap((window) =>
    window !== undefined &&
    window !== null &&
    window.usedPercent >= 100 &&
    window.resetsAt !== null
      ? [window.resetsAt]
      : [],
  );
  if (resets.length === 0) return undefined;
  const reset = new Date(Math.max(...resets) * 1000);
  return Number.isFinite(reset.getTime()) ? reset.toISOString() : undefined;
};

const itemTypeSchema = Schema.Struct({
  item: Schema.Struct({ type: Schema.String }),
});

/** Why a compaction ran: on its own as the context filled, or after a confirmed `/compact`. */
type CompactionTrigger = "auto" | "manual";

/** The turn a Codex frame reports on: its thread, and whether `/compact` started it. */
type CodexSignalTurn = {
  readonly compaction?: boolean;
  readonly threadId: string;
};

/** What a Codex frame says about the running turn's signal; the conversation module's report has the same shape. */
type TurnSignalReport =
  | {
      readonly clear: "compacting" | "rate_limited" | "unknown";
      readonly compacted?: { readonly trigger: CompactionTrigger };
    }
  | {
      readonly name?: string;
      readonly set: "compacting" | "rate_limited" | "unknown";
    };

const threadStatusSchema = Schema.Struct({
  status: Schema.Struct({ type: Schema.String }),
  threadId: Schema.optional(Schema.String),
});

const ACTIVITY_ITEM_TYPES: ReadonlySet<string> = new Set([
  "agentMessage",
  "commandExecution",
  "dynamicToolCall",
  "fileChange",
  "mcpToolCall",
  "reasoning",
  "userMessage",
]);

const KNOWN_THREAD_STATUSES: ReadonlySet<string> = new Set([
  "active",
  "idle",
  "notLoaded",
  "systemError",
]);

const itemSignal = (
  method: string,
  parameters: unknown,
  trigger: CompactionTrigger,
): TurnSignalReport | undefined => {
  const type = decodeWith(itemTypeSchema)(parameters)?.item.type;
  if (type === "contextCompaction") {
    if (method === "item/started") return { set: "compacting" };
    return method === "item/completed"
      ? { clear: "compacting", compacted: { trigger } }
      : { clear: "compacting" };
  }
  return type !== undefined && ACTIVITY_ITEM_TYPES.has(type)
    ? { clear: "rate_limited" }
    : undefined;
};

/**
 * What a turn notification says about the running turn's signal, or nothing.
 * Codex starts and ends a `contextCompaction` item around a compaction (its
 * end marks the conversation compacted, by `trigger`: `manual` in a turn
 * that `/compact` started, else `auto`; Codex reports no token counts), and
 * reports a retried 429 as an `error` that will retry; a recognized item after
 * that means the limit passed. A usage limit stays a terminal error. A thread
 * status this version knows ends an unreadable signal and one it does not know
 * reads as `unknown`, with its name. A status frame that names another thread
 * than the turn's thread, and a frame it cannot read, change nothing.
 */
export const codexSignal = (
  method: string,
  parameters: unknown,
  { compaction = false, threadId }: CodexSignalTurn,
): TurnSignalReport | undefined => {
  if (method === "error") {
    const reported = codexErrorNotification(parameters);
    return reported?.willRetry === true &&
      reported.failure.code === "rate_limited"
      ? { set: "rate_limited" }
      : undefined;
  }
  if (method === "thread/status/changed") {
    const frame = decodeWith(threadStatusSchema)(parameters);
    const type = frame?.status.type;
    if (type === undefined) return undefined;
    if (frame?.threadId !== undefined && frame.threadId !== threadId)
      return undefined;
    return KNOWN_THREAD_STATUSES.has(type)
      ? { clear: "unknown" }
      : { name: `thread_status:${type}`, set: "unknown" };
  }
  return method.startsWith("item/")
    ? itemSignal(method, parameters, compaction ? "manual" : "auto")
    : undefined;
};

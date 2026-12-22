import type { FailureDetail } from "@maiaos/protocol";
import { Schema } from "effect";

export const decodeWith =
  <TValue>(schema: Schema.Codec<TValue>) =>
  (value: unknown): TValue | undefined => {
    const decoded = Schema.decodeUnknownOption(schema)(value);
    return decoded._tag === "Some" ? decoded.value : undefined;
  };

export const codexErrorSchema = Schema.Struct({
  codexErrorInfo: Schema.optional(Schema.Unknown),
  message: Schema.optional(Schema.String),
});

export const errorSchema = Schema.Struct({
  error: codexErrorSchema,
  willRetry: Schema.optional(Schema.Boolean),
});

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

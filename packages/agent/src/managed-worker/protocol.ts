import type {
  MaiaAgentProviderCredential,
  MaiaAgentThinkingLevel,
} from "../runtime/index.js";

export const MANAGED_PI_WORKER_PROTOCOL_VERSION = 1 as const;
export const MANAGED_PI_WORKER_MAX_INPUT_BYTES = 64 * 1024;
export const MANAGED_PI_WORKER_MAX_OUTPUT_BYTES = 1024 * 1024;
export const MANAGED_PI_WORKER_MAX_PROMPT_BYTES = 48 * 1024;
export const MANAGED_PI_WORKER_MAX_RESPONSE_BYTES = 32 * 1024;
export const MANAGED_PI_WORKER_MAX_HISTORY_BYTES = 32 * 1024;
export const MANAGED_PI_WORKER_MAX_HISTORY_INPUT_BYTES = 16 * 1024;
export const MANAGED_PI_WORKER_MAX_HISTORY_TURNS = 32;
export const MANAGED_PI_WORKER_MAX_CREDENTIAL_TOKEN_BYTES = 24 * 1024;

export type ManagedPiHistoryTurn = {
  readonly inputText: string;
  readonly responseText: string;
};

export type ManagedPiWorkerCommand =
  | {
      readonly agentDirectory: string;
      readonly history: readonly ManagedPiHistoryTurn[];
      readonly model?: string;
      readonly protocolVersion: 1;
      readonly providerCredential?: MaiaAgentProviderCredential;
      readonly requestId: string;
      readonly sessionId: string;
      readonly thinkingLevel?: MaiaAgentThinkingLevel;
      // Trusted worker initialization metadata, never a permission grant.
      readonly toolProjection?: "session.show/v1";
      readonly type: "initialize";
      readonly workingDirectory: string;
    }
  | {
      readonly requestId: string;
      readonly text: string;
      readonly turnId: string;
      readonly type: "prompt";
    }
  | {
      readonly requestId: string;
      readonly turnId: string;
      readonly type: "interrupt";
    }
  | { readonly requestId: string; readonly type: "shutdown" };

export type ManagedPiWorkerErrorCode =
  "invalid_request" | "invalid_state" | "request_conflict" | "runtime_failed";

export type ManagedPiWorkerEvent =
  | {
      readonly code: ManagedPiWorkerErrorCode;
      readonly fatal: boolean;
      readonly message: string;
      readonly requestId?: string;
      readonly type: "error";
    }
  | {
      readonly protocolVersion: 1;
      readonly requestId: string;
      readonly type: "initialized";
      readonly workerSessionId: string;
    }
  | {
      readonly requestId: string;
      readonly responseText: string;
      readonly turnId: string;
      readonly type: "turn.completed";
    }
  | {
      readonly requestId: string;
      readonly turnId: string;
      readonly type: "turn.interrupted";
    }
  | {
      readonly requestId: string;
      readonly turnId: string;
      readonly type: "turn.started";
    }
  | { readonly requestId: string; readonly type: "shutdown.complete" };

export class ManagedPiWorkerProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagedPiWorkerProtocolError";
  }
}

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const identifierPattern =
  /^[A-Za-z0-9](?:[A-Za-z0-9._:-]{0,126}[A-Za-z0-9])?$/u;

const requireIdentifier = (value: unknown, label: string): string => {
  if (typeof value !== "string" || !identifierPattern.test(value)) {
    throw new ManagedPiWorkerProtocolError(`The ${label} is invalid.`);
  }
  return value;
};

const requireText = (
  value: unknown,
  label: string,
  maximum: number,
): string => {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    utf8Bytes(value) > maximum
  ) {
    throw new ManagedPiWorkerProtocolError(`The ${label} is invalid.`);
  }
  return value;
};

const requireExactKeys = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): void => {
  const allowed = new Set([...required, ...optional]);
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !allowed.has(key))
  ) {
    throw new ManagedPiWorkerProtocolError(
      "The worker command shape is invalid.",
    );
  }
};

const parseHistoryTurn = (entry: unknown): ManagedPiHistoryTurn => {
  if (!isRecord(entry)) {
    throw new ManagedPiWorkerProtocolError("The Maia turn history is invalid.");
  }
  requireExactKeys(entry, ["inputText", "responseText"]);
  return {
    inputText: requireText(
      entry.inputText,
      "history input",
      MANAGED_PI_WORKER_MAX_HISTORY_INPUT_BYTES,
    ),
    responseText: requireText(
      entry.responseText,
      "history response",
      32 * 1024,
    ),
  };
};

const parseHistory = (value: unknown): readonly ManagedPiHistoryTurn[] => {
  if (
    !Array.isArray(value) ||
    value.length > MANAGED_PI_WORKER_MAX_HISTORY_TURNS
  ) {
    throw new ManagedPiWorkerProtocolError("The Maia turn history is invalid.");
  }
  const history = value.map(parseHistoryTurn);
  if (
    utf8Bytes(JSON.stringify(history)) > MANAGED_PI_WORKER_MAX_HISTORY_BYTES
  ) {
    throw new ManagedPiWorkerProtocolError(
      "The Maia turn history is too large.",
    );
  }
  return history;
};

const thinkingLevels = new Set<unknown>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

const invalidProviderCredential = () =>
  new ManagedPiWorkerProtocolError("The provider credential is invalid.");
const providerToken = (value: unknown, label: string): string =>
  requireText(value, label, MANAGED_PI_WORKER_MAX_CREDENTIAL_TOKEN_BYTES);

/** OpenRouter's subscription stores an access key with an empty refresh token. */
const refreshToken = (value: unknown): string =>
  value === "" ? value : providerToken(value, "provider refresh token");

const parseProviderAuth = (
  value: Record<string, unknown>,
): MaiaAgentProviderCredential["auth"] => {
  requireExactKeys(value, [
    "access",
    "accountId",
    "expires",
    "refresh",
    "type",
  ]);
  if (
    value.type !== "oauth" ||
    typeof value.expires !== "number" ||
    !Number.isSafeInteger(value.expires) ||
    value.expires < 0
  ) {
    throw invalidProviderCredential();
  }
  return {
    access: providerToken(value.access, "provider access token"),
    accountId: requireText(value.accountId, "provider account id", 512),
    expires: value.expires,
    refresh: refreshToken(value.refresh),
    type: "oauth",
  };
};

const parseProviderCredential = (
  value: unknown,
  model: unknown,
): MaiaAgentProviderCredential => {
  if (!isRecord(value) || !isRecord(value.auth)) {
    throw invalidProviderCredential();
  }
  requireExactKeys(value, ["auth", "providerId"]);
  const providerId = requireIdentifier(value.providerId, "provider id");
  if (typeof model !== "string" || !model.startsWith(`${providerId}/`)) {
    throw invalidProviderCredential();
  }
  return { auth: parseProviderAuth(value.auth), providerId };
};

const validateToolProjection = (value: unknown): void => {
  if (value !== undefined && value !== "session.show/v1") {
    throw new ManagedPiWorkerProtocolError(
      "The worker tool projection is unsupported.",
    );
  }
};

const validateInitialize = (value: Record<string, unknown>): void => {
  requireExactKeys(
    value,
    [
      "agentDirectory",
      "history",
      "protocolVersion",
      "requestId",
      "sessionId",
      "type",
      "workingDirectory",
    ],
    ["model", "providerCredential", "thinkingLevel", "toolProjection"],
  );
  if (value.protocolVersion !== MANAGED_PI_WORKER_PROTOCOL_VERSION) {
    throw new ManagedPiWorkerProtocolError(
      "The worker protocol version is unsupported.",
    );
  }
  validateToolProjection(value.toolProjection);
  if (
    value.thinkingLevel !== undefined &&
    !thinkingLevels.has(value.thinkingLevel)
  ) {
    throw new ManagedPiWorkerProtocolError("The thinking level is invalid.");
  }
};

const initializeOptionalFields = (value: Record<string, unknown>) => ({
  ...(value.toolProjection === undefined
    ? {}
    : { toolProjection: "session.show/v1" as const }),
  ...(value.model === undefined
    ? {}
    : { model: requireText(value.model, "model", 256) }),
  ...(value.providerCredential === undefined
    ? {}
    : {
        providerCredential: parseProviderCredential(
          value.providerCredential,
          value.model,
        ),
      }),
  ...(value.thinkingLevel === undefined
    ? {}
    : { thinkingLevel: value.thinkingLevel as MaiaAgentThinkingLevel }),
});

const parseInitialize = (
  value: Record<string, unknown>,
): Extract<ManagedPiWorkerCommand, { readonly type: "initialize" }> => {
  validateInitialize(value);
  return {
    agentDirectory: requireText(value.agentDirectory, "agent directory", 4096),
    history: parseHistory(value.history),
    ...initializeOptionalFields(value),
    protocolVersion: MANAGED_PI_WORKER_PROTOCOL_VERSION,
    requestId: requireIdentifier(value.requestId, "request id"),
    sessionId: requireIdentifier(value.sessionId, "session id"),
    type: "initialize",
    workingDirectory: requireText(
      value.workingDirectory,
      "working directory",
      4096,
    ),
  };
};

const parsePrompt = (
  value: Record<string, unknown>,
): ManagedPiWorkerCommand => {
  requireExactKeys(value, ["requestId", "text", "turnId", "type"]);
  return {
    requestId: requireIdentifier(value.requestId, "request id"),
    text: requireText(value.text, "prompt", MANAGED_PI_WORKER_MAX_PROMPT_BYTES),
    turnId: requireIdentifier(value.turnId, "turn id"),
    type: "prompt",
  };
};

const parseShortCommand = (
  value: Record<string, unknown>,
): ManagedPiWorkerCommand => {
  if (value.type === "interrupt") {
    requireExactKeys(value, ["requestId", "turnId", "type"]);
    return {
      requestId: requireIdentifier(value.requestId, "request id"),
      turnId: requireIdentifier(value.turnId, "turn id"),
      type: "interrupt",
    };
  }
  requireExactKeys(value, ["requestId", "type"]);
  return {
    requestId: requireIdentifier(value.requestId, "request id"),
    type: "shutdown",
  };
};

const parseJsonRecord = (line: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(line);
    if (isRecord(value) && typeof value.type === "string") return value;
  } catch {
    throw new ManagedPiWorkerProtocolError(
      "The worker command is not valid JSON.",
    );
  }
  throw new ManagedPiWorkerProtocolError("The worker command is invalid.");
};

export const parseManagedPiWorkerCommand = (
  line: string,
): ManagedPiWorkerCommand => {
  if (
    line.length === 0 ||
    line.includes("\r") ||
    line.includes("\n") ||
    utf8Bytes(line) > MANAGED_PI_WORKER_MAX_INPUT_BYTES
  ) {
    throw new ManagedPiWorkerProtocolError("The worker command is too large.");
  }
  const value = parseJsonRecord(line);
  if (value.type === "initialize") return parseInitialize(value);
  if (value.type === "prompt") return parsePrompt(value);
  if (value.type === "interrupt" || value.type === "shutdown") {
    return parseShortCommand(value);
  }
  throw new ManagedPiWorkerProtocolError(
    "The worker command type is unsupported.",
  );
};

const parseTurnEvent = (
  value: Record<string, unknown>,
): ManagedPiWorkerEvent => {
  const base = {
    requestId: requireIdentifier(value.requestId, "request id"),
    turnId: requireIdentifier(value.turnId, "turn id"),
  };
  if (value.type === "turn.completed") {
    requireExactKeys(value, ["requestId", "responseText", "turnId", "type"]);
    return {
      ...base,
      responseText: requireText(
        value.responseText,
        "response text",
        MANAGED_PI_WORKER_MAX_RESPONSE_BYTES,
      ),
      type: "turn.completed",
    };
  }
  requireExactKeys(value, ["requestId", "turnId", "type"]);
  return { ...base, type: value.type as "turn.interrupted" | "turn.started" };
};

const parseInitializedEvent = (
  value: Record<string, unknown>,
): ManagedPiWorkerEvent => {
  requireExactKeys(value, [
    "protocolVersion",
    "requestId",
    "type",
    "workerSessionId",
  ]);
  if (value.protocolVersion !== MANAGED_PI_WORKER_PROTOCOL_VERSION) {
    throw new ManagedPiWorkerProtocolError(
      "The worker protocol version is unsupported.",
    );
  }
  return {
    protocolVersion: MANAGED_PI_WORKER_PROTOCOL_VERSION,
    requestId: requireIdentifier(value.requestId, "request id"),
    type: "initialized",
    workerSessionId: requireIdentifier(
      value.workerSessionId,
      "worker session id",
    ),
  };
};

const workerErrorCodes = new Set([
  "invalid_request",
  "invalid_state",
  "request_conflict",
  "runtime_failed",
]);
const parseWorkerError = (
  value: Record<string, unknown>,
): ManagedPiWorkerEvent => {
  requireExactKeys(value, ["code", "fatal", "message", "type"], ["requestId"]);
  if (
    typeof value.code !== "string" ||
    !workerErrorCodes.has(value.code) ||
    typeof value.fatal !== "boolean"
  ) {
    throw new ManagedPiWorkerProtocolError(
      "The worker error event is invalid.",
    );
  }
  return {
    code: value.code as ManagedPiWorkerErrorCode,
    fatal: value.fatal,
    message: requireText(value.message, "error message", 512),
    ...(value.requestId === undefined
      ? {}
      : { requestId: requireIdentifier(value.requestId, "request id") }),
    type: "error",
  };
};

const parseWorkerEventRecord = (
  value: Record<string, unknown>,
): ManagedPiWorkerEvent => {
  if (value.type === "initialized") return parseInitializedEvent(value);
  if (value.type === "error") return parseWorkerError(value);
  if (value.type === "shutdown.complete") {
    requireExactKeys(value, ["requestId", "type"]);
    return {
      requestId: requireIdentifier(value.requestId, "request id"),
      type: "shutdown.complete",
    };
  }
  if (
    value.type === "turn.completed" ||
    value.type === "turn.interrupted" ||
    value.type === "turn.started"
  ) {
    return parseTurnEvent(value);
  }
  throw new ManagedPiWorkerProtocolError(
    "The worker event type is unsupported.",
  );
};

export const parseManagedPiWorkerEvent = (
  line: string,
): ManagedPiWorkerEvent => {
  if (
    line.length === 0 ||
    line.includes("\r") ||
    line.includes("\n") ||
    utf8Bytes(line) > MANAGED_PI_WORKER_MAX_OUTPUT_BYTES
  ) {
    throw new ManagedPiWorkerProtocolError("The worker event is too large.");
  }
  return parseWorkerEventRecord(parseJsonRecord(line));
};

export const encodeManagedPiWorkerCommand = (
  command: ManagedPiWorkerCommand,
): string => {
  let record: string;
  try {
    record = JSON.stringify(command);
  } catch {
    throw new ManagedPiWorkerProtocolError(
      "The worker command cannot be encoded.",
    );
  }
  parseManagedPiWorkerCommand(record);
  const line = `${record}\n`;
  if (utf8Bytes(line) > MANAGED_PI_WORKER_MAX_INPUT_BYTES) {
    throw new ManagedPiWorkerProtocolError("The worker command is too large.");
  }
  return line;
};

export const encodeManagedPiWorkerEvent = (
  event: ManagedPiWorkerEvent,
): string => {
  const line = `${JSON.stringify(event)}\n`;
  if (utf8Bytes(line) > MANAGED_PI_WORKER_MAX_OUTPUT_BYTES) {
    throw new ManagedPiWorkerProtocolError("The worker event is too large.");
  }
  return line;
};

import type { TurnInput, TurnTokenUsage } from "@maiaos/protocol";
import { MAX_TURN_RESPONSE_BYTES } from "@maiaos/protocol";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as SchemaIssue from "effect/SchemaIssue";

import {
  type CodexInitializeResult,
  parseCodexExecutableVersion,
  parseCodexInitializeResponse,
  requireCodexAccountReadResponse,
} from "./protocol.js";

const utf8 = new TextEncoder();

// Official 0.147 AgentMessage.phase is JSON null when omitted.
const omittedPhase: null = JSON.parse("null");

// Adapter-local hostile bounds. Item/message counts stay finite and well below
// the review's 1,024 suggestion. UTF-8 text uses 2x the public Maia response
// budget so finishTurn can still persist output_limit_exceeded at 32 KiB.
export const CODEX_ADAPTER_BOUNDS = {
  accumulatedMessageBytes: MAX_TURN_RESPONSE_BYTES * 2,
  accumulatedMessages: 256,
  agentMessageBytes: MAX_TURN_RESPONSE_BYTES * 2,
  instructionSources: 64,
  runtimeWorkspaceRoots: 16,
  threadTurns: 256,
  turnItems: 256,
} as const;

const optionalUnknown = Schema.optional(Schema.Unknown);
const optionalString = Schema.optional(Schema.NullOr(Schema.String));
const optionalNullableNumber = Schema.optional(Schema.NullOr(Schema.Number));
const textElementsKey = "text_elements";
const adapterDecodeOptions = {
  errors: "all",
  onExcessProperty: "ignore",
} as const;
const APPROVAL_METHODS = new Set([
  "applyPatchApproval",
  "execCommandApproval",
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
]);

export type CodexAdapterDecodeStage =
  | "decode_notification"
  | "decode_thread"
  | "decode_turn"
  | "identity"
  | "message_bound"
  | "prestart_bound";

export type CodexAdapterIssueCode =
  "bound" | "excess_property" | "identity" | "missing_key" | "type";

export type CodexAdapterMethod =
  | "account.read"
  | "approval"
  | "initialize"
  | "item.completed"
  | "prestart"
  | "thread.name"
  | "thread.start"
  | "token.usage"
  | "turn.completed"
  | "turn.interrupt"
  | "turn.start"
  | "turn.started"
  | "unknown";

export const CODEX_TURN_INTERRUPT_REQUEST_ID = 5 as const;

export type CodexAdapterDiscriminator = {
  readonly issueCode: CodexAdapterIssueCode;
  readonly method: CodexAdapterMethod;
  readonly stage: CodexAdapterDecodeStage;
};

export class CodexSessionProtocolFailure extends Error {
  constructor(
    message: string,
    readonly discriminator?: CodexAdapterDiscriminator,
  ) {
    super(message);
    this.name = "CodexSessionProtocolFailure";
  }
}

const issueCodeFromSchemaIssue = (
  issue: SchemaIssue.Issue,
): CodexAdapterIssueCode => {
  switch (issue._tag) {
    case "MissingKey":
      return "missing_key";
    case "UnexpectedKey":
      return "excess_property";
    case "Filter":
      return "bound";
    case "Encoding":
    case "Pointer":
      return issueCodeFromSchemaIssue(issue.issue);
    case "AnyOf":
    case "Composite": {
      const codes = new Set(
        issue.issues.map((child) => issueCodeFromSchemaIssue(child)),
      );
      if (codes.has("bound")) return "bound";
      if (codes.has("missing_key")) return "missing_key";
      if (codes.has("excess_property")) return "excess_property";
      return "type";
    }
    case "Forbidden":
    case "InvalidType":
    case "InvalidValue":
    case "OneOf":
      return "type";
  }
};

const issueCodeFromUnknownError = (error: unknown): CodexAdapterIssueCode => {
  if (Schema.isSchemaError(error)) {
    return issueCodeFromSchemaIssue(error.issue);
  }
  return "type";
};

const decodeOrFail =
  <T>(
    decode: (value: unknown) => T,
    method: CodexAdapterMethod,
    stage: CodexAdapterDecodeStage,
  ): ((value: unknown) => T) =>
  (value: unknown): T => {
    try {
      return decode(value);
    } catch (error) {
      if (error instanceof CodexSessionProtocolFailure) throw error;
      throw new CodexSessionProtocolFailure(
        "The Codex adapter record is invalid.",
        {
          issueCode: issueCodeFromUnknownError(error),
          method,
          stage,
        },
      );
    }
  };

const turnEffectSchema = Schema.Struct({
  completedAt: optionalNullableNumber,
  durationMs: optionalNullableNumber,
  error: Schema.optional(Schema.NullOr(Schema.Unknown)),
  id: Schema.String.check(Schema.isLengthBetween(1, 256)),
  items: Schema.Array(Schema.Unknown).check(
    Schema.isMaxLength(CODEX_ADAPTER_BOUNDS.turnItems),
  ),
  itemsView: Schema.optional(Schema.Literals(["notLoaded", "summary", "full"])),
  startedAt: optionalNullableNumber,
  status: Schema.Literals(["completed", "interrupted", "failed", "inProgress"]),
});

const agentMessageEffectSchema = Schema.Struct({
  id: Schema.String.check(Schema.isLengthBetween(1, 256)),
  memoryCitation: Schema.optional(Schema.NullOr(Schema.Unknown)),
  phase: Schema.optional(
    Schema.NullOr(Schema.Literals(["commentary", "final_answer"])),
  ),
  text: Schema.String.check(
    Schema.makeFilter(
      (value) =>
        utf8.encode(value).byteLength <= CODEX_ADAPTER_BOUNDS.agentMessageBytes,
      {
        expected: "codex agent message encoded as at most 65536 UTF-8 bytes",
      },
    ),
  ),
  type: Schema.Literal("agentMessage"),
});

const tokenUsageBreakdownEffectSchema = Schema.Struct({
  cachedInputTokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  cacheWriteInputTokens: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
  inputTokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  outputTokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  reasoningOutputTokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  totalTokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

const decodeTurnStartResponse = decodeOrFail(
  Schema.decodeUnknownSync(
    Schema.Struct({
      id: Schema.Literal(4),
      result: Schema.Struct({ turn: turnEffectSchema }),
    }),
    adapterDecodeOptions,
  ),
  "turn.start",
  "decode_turn",
);
const decodeTurnInterruptResponse = decodeOrFail(
  Schema.decodeUnknownSync(
    Schema.Struct({
      id: Schema.Literal(CODEX_TURN_INTERRUPT_REQUEST_ID),
      result: Schema.Unknown,
    }),
    adapterDecodeOptions,
  ),
  "turn.interrupt",
  "decode_turn",
);
const decodeTurnStartedNotification = decodeOrFail(
  Schema.decodeUnknownSync(
    Schema.Struct({
      method: Schema.Literal("turn/started"),
      params: Schema.Struct({
        threadId: Schema.String,
        turn: turnEffectSchema,
      }),
    }),
    adapterDecodeOptions,
  ),
  "turn.started",
  "decode_notification",
);
const decodeTurnCompletedNotification = decodeOrFail(
  Schema.decodeUnknownSync(
    Schema.Struct({
      method: Schema.Literal("turn/completed"),
      params: Schema.Struct({
        threadId: Schema.String,
        turn: turnEffectSchema,
      }),
    }),
    adapterDecodeOptions,
  ),
  "turn.completed",
  "decode_notification",
);
const decodeItemCompletedNotification = decodeOrFail(
  Schema.decodeUnknownSync(
    Schema.Struct({
      method: Schema.Literal("item/completed"),
      params: Schema.Struct({
        completedAtMs: Schema.Number,
        item: Schema.Unknown,
        threadId: Schema.String,
        turnId: Schema.String,
      }),
    }),
    adapterDecodeOptions,
  ),
  "item.completed",
  "decode_notification",
);
const decodeTokenUsageNotification = decodeOrFail(
  Schema.decodeUnknownSync(
    Schema.Struct({
      method: Schema.Literal("thread/tokenUsage/updated"),
      params: Schema.Struct({
        threadId: Schema.String,
        tokenUsage: Schema.Struct({
          last: tokenUsageBreakdownEffectSchema,
          modelContextWindow: Schema.NullOr(Schema.Number),
          total: tokenUsageBreakdownEffectSchema,
        }),
        turnId: Schema.String,
      }),
    }),
    adapterDecodeOptions,
  ),
  "token.usage",
  "decode_notification",
);
const decodeAgentMessage = Schema.decodeUnknownSync(
  agentMessageEffectSchema,
  adapterDecodeOptions,
);
const decodeAgentMessageFor = (method: CodexAdapterMethod) =>
  decodeOrFail(decodeAgentMessage, method, "decode_notification");

const threadSchema = Schema.Struct({
  agentNickname: optionalString,
  agentRole: optionalString,
  canAcceptDirectInput: Schema.optional(Schema.Boolean),
  cliVersion: Schema.String,
  createdAt: Schema.Int,
  cwd: Schema.String,
  ephemeral: Schema.Boolean,
  extra: optionalUnknown,
  forkedFromId: optionalString,
  gitInfo: optionalUnknown,
  historyMode: Schema.optional(Schema.String),
  id: Schema.String.check(Schema.isLengthBetween(1, 256)),
  modelProvider: Schema.String,
  name: optionalString,
  parentThreadId: optionalString,
  path: optionalString,
  preview: Schema.String,
  recencyAt: optionalUnknown,
  section: optionalUnknown,
  sectionEnteredAt: optionalUnknown,
  sessionId: Schema.String.check(Schema.isLengthBetween(1, 256)),
  source: Schema.Unknown,
  status: Schema.Unknown,
  threadSource: optionalUnknown,
  turns: Schema.Array(Schema.Unknown).check(
    Schema.isMaxLength(CODEX_ADAPTER_BOUNDS.threadTurns),
  ),
  updatedAt: Schema.Int,
});

const threadStartResponseSchema = Schema.Struct({
  id: Schema.Literal(2),
  result: Schema.Struct({
    activePermissionProfile: optionalUnknown,
    approvalPolicy: Schema.Unknown,
    approvalsReviewer: Schema.Unknown,
    cwd: Schema.String,
    initialTurnsPage: optionalUnknown,
    instructionSources: Schema.optional(
      Schema.Array(Schema.String).check(
        Schema.isMaxLength(CODEX_ADAPTER_BOUNDS.instructionSources),
      ),
    ),
    itemsBackwardsCursor: optionalString,
    model: Schema.String,
    modelProvider: Schema.String,
    multiAgentMode: Schema.optional(Schema.String),
    reasoningEffort: optionalUnknown,
    runtimeWorkspaceRoots: Schema.optional(
      Schema.Array(Schema.String).check(
        Schema.isMaxLength(CODEX_ADAPTER_BOUNDS.runtimeWorkspaceRoots),
      ),
    ),
    sandbox: Schema.Unknown,
    serviceTier: optionalString,
    thread: threadSchema,
    turnsBackwardsCursor: optionalString,
  }),
});

const decodeThreadStartResponse = decodeOrFail(
  Schema.decodeUnknownSync(threadStartResponseSchema, adapterDecodeOptions),
  "thread.start",
  "decode_thread",
);
const decodeThreadSetNameResponse = decodeOrFail(
  Schema.decodeUnknownSync(
    Schema.Struct({ id: Schema.Literal(3), result: Schema.Unknown }),
    adapterDecodeOptions,
  ),
  "thread.name",
  "decode_thread",
);
const decodeSessionInitializeResult = decodeOrFail(
  parseCodexInitializeResponse,
  "initialize",
  "identity",
);
const decodeSessionAccountReadResponse = decodeOrFail(
  requireCodexAccountReadResponse,
  "account.read",
  "identity",
);

export type CodexSessionBinding = {
  readonly executableVersion: string;
  readonly runtimeSessionId: string;
  readonly runtimeThreadId: string;
};

export type CodexTurnCompletion =
  | {
      readonly responseText: string;
      readonly state: "completed";
      readonly tokenUsage?: TurnTokenUsage;
    }
  | { readonly state: "failed" | "interrupted" };

export type CodexCompletedTurnProjection = {
  readonly id: string;
  readonly itemsView: "full" | "notLoaded" | "summary";
  readonly status: "completed" | "failed" | "interrupted";
};

export type CodexTurnProtocolRecord =
  | {
      readonly kind: "agentMessage";
      readonly phase: "commentary" | "final_answer" | null;
      readonly text: string;
    }
  | {
      readonly kind: "approval";
      readonly method: string;
      readonly requestId: number | string;
    }
  | {
      readonly kind: "completed";
      readonly messages: readonly {
        readonly phase: "commentary" | "final_answer" | null;
        readonly text: string;
      }[];
      readonly turn: CodexCompletedTurnProjection;
    }
  | { readonly kind: "started"; readonly runtimeTurnId: string }
  | { readonly kind: "tokenUsage"; readonly tokenUsage: TurnTokenUsage };

export type CodexSessionHandshakeState = {
  readonly executableVersion: string;
  readonly initialize: CodexInitializeResult;
};

export const parseSessionInitializeResponse = (
  value: unknown,
): CodexSessionHandshakeState => {
  const initialize = decodeSessionInitializeResult(value);
  const executableVersion = parseCodexExecutableVersion(initialize);
  if (executableVersion === undefined) {
    throw new CodexSessionProtocolFailure(
      "The Codex App Server version is invalid.",
      { issueCode: "identity", method: "initialize", stage: "identity" },
    );
  }
  return { executableVersion, initialize };
};

export const requireSessionAccountReadResponse =
  decodeSessionAccountReadResponse;

export const parseThreadStartResponse = (
  value: unknown,
): Omit<CodexSessionBinding, "executableVersion"> => {
  const response = decodeThreadStartResponse(value);
  if (response.result.thread.ephemeral) {
    throw new CodexSessionProtocolFailure(
      "The Codex session thread must be durable.",
      { issueCode: "type", method: "thread.start", stage: "decode_thread" },
    );
  }
  return {
    runtimeSessionId: response.result.thread.sessionId,
    runtimeThreadId: response.result.thread.id,
  };
};

export const requireThreadSetNameResponse = (value: unknown): void => {
  decodeThreadSetNameResponse(value);
};

const requireTurnIdentity = (
  actual: { readonly threadId: string; readonly turnId: string },
  expected: CodexTurnIdentity,
  method: CodexAdapterMethod,
): void => {
  if (
    actual.threadId !== expected.runtimeThreadId ||
    actual.turnId !== expected.runtimeTurnId
  ) {
    throw new CodexSessionProtocolFailure(
      "The Codex turn identity does not match its session.",
      { issueCode: "identity", method, stage: "identity" },
    );
  }
};

const tokenUsageFromBreakdown = (
  value: typeof tokenUsageBreakdownEffectSchema.Type,
): TurnTokenUsage => ({
  cachedInputTokens: value.cachedInputTokens,
  inputTokens: value.inputTokens,
  outputTokens: value.outputTokens,
  reasoningOutputTokens: value.reasoningOutputTokens,
  totalTokens: value.totalTokens,
});

const approvalRequestId = (value: {
  readonly id?: unknown;
  readonly params?: unknown;
}): {
  readonly requestId: number | string;
  readonly threadId: string;
  readonly turnId: string;
} => {
  if (
    (typeof value.id !== "string" && typeof value.id !== "number") ||
    !Predicate.isObject(value.params) ||
    typeof value.params.threadId !== "string" ||
    typeof value.params.turnId !== "string"
  ) {
    throw new CodexSessionProtocolFailure(
      "The Codex approval request identity is invalid.",
      { issueCode: "identity", method: "approval", stage: "identity" },
    );
  }
  return {
    requestId: value.id,
    threadId: value.params.threadId,
    turnId: value.params.turnId,
  };
};

const requestIdentity = (
  value: {
    readonly id?: unknown;
    readonly method?: unknown;
    readonly params?: unknown;
  },
  expected: CodexTurnIdentity,
): CodexTurnProtocolRecord | undefined => {
  if (typeof value.method !== "string" || !APPROVAL_METHODS.has(value.method)) {
    return;
  }
  const identity = approvalRequestId(value);
  requireTurnIdentity(identity, expected, "approval");
  return {
    kind: "approval",
    method: value.method,
    requestId: identity.requestId,
  };
};

const rejectMessageBound = (method: CodexAdapterMethod): never => {
  throw new CodexSessionProtocolFailure(
    "The Codex completed-turn message buffer exceeded its bound.",
    { issueCode: "bound", method, stage: "message_bound" },
  );
};

const appendCompletedMessage = (
  messages: {
    readonly phase: "commentary" | "final_answer" | null;
    readonly text: string;
  }[],
  encodedBytes: number,
  item: unknown,
): number => {
  if (!Predicate.isObject(item) || item.type !== "agentMessage") {
    return encodedBytes;
  }
  const message = decodeAgentMessageFor("turn.completed")(item);
  const size = utf8.encode(message.text).byteLength;
  if (
    messages.length >= CODEX_ADAPTER_BOUNDS.accumulatedMessages ||
    encodedBytes + size > CODEX_ADAPTER_BOUNDS.accumulatedMessageBytes
  ) {
    return rejectMessageBound("turn.completed");
  }
  messages.push({
    phase: message.phase ?? omittedPhase,
    text: message.text,
  });
  return encodedBytes + size;
};

const completedTurnMessages = (
  turn: typeof turnEffectSchema.Type,
): readonly {
  readonly phase: "commentary" | "final_answer" | null;
  readonly text: string;
}[] => {
  const messages: {
    readonly phase: "commentary" | "final_answer" | null;
    readonly text: string;
  }[] = [];
  let encodedBytes = 0;
  turn.items.forEach((item) => {
    encodedBytes = appendCompletedMessage(messages, encodedBytes, item);
  });
  return messages;
};

export const parseCodexTurnStartResponse = (value: unknown): string => {
  const response = decodeTurnStartResponse(value);
  if (response.result.turn.status !== "inProgress") {
    throw new CodexSessionProtocolFailure(
      "The Codex turn did not enter the running state.",
      { issueCode: "type", method: "turn.start", stage: "decode_turn" },
    );
  }
  return response.result.turn.id;
};

export const requireTurnInterruptResponse = (value: unknown): void => {
  const response = decodeTurnInterruptResponse(value);
  if (!Predicate.isObject(response.result)) {
    throw new CodexSessionProtocolFailure(
      "The Codex adapter record is invalid.",
      {
        issueCode: "type",
        method: "turn.interrupt",
        stage: "decode_turn",
      },
    );
  }
};

type CodexTurnIdentity = {
  readonly runtimeThreadId: string;
  readonly runtimeTurnId: string;
};

const parseTurnStarted = (
  value: unknown,
  expected: CodexTurnIdentity,
): CodexTurnProtocolRecord => {
  const notification = decodeTurnStartedNotification(value);
  requireTurnIdentity(
    {
      threadId: notification.params.threadId,
      turnId: notification.params.turn.id,
    },
    expected,
    "turn.started",
  );
  if (notification.params.turn.status !== "inProgress") {
    throw new CodexSessionProtocolFailure(
      "The Codex turn-start notification is not running.",
      {
        issueCode: "type",
        method: "turn.started",
        stage: "decode_notification",
      },
    );
  }
  return { kind: "started", runtimeTurnId: notification.params.turn.id };
};

const parseCompletedItem = (
  value: unknown,
  expected: CodexTurnIdentity,
): CodexTurnProtocolRecord | undefined => {
  const notification = decodeItemCompletedNotification(value);
  requireTurnIdentity(
    {
      threadId: notification.params.threadId,
      turnId: notification.params.turnId,
    },
    expected,
    "item.completed",
  );
  const item = notification.params.item;
  if (!Predicate.isObject(item) || item.type !== "agentMessage") return;
  const message = decodeAgentMessageFor("item.completed")(item);
  return {
    kind: "agentMessage",
    phase: message.phase ?? omittedPhase,
    text: message.text,
  };
};

const parseTokenUsage = (
  value: unknown,
  expected: CodexTurnIdentity,
): CodexTurnProtocolRecord => {
  const notification = decodeTokenUsageNotification(value);
  requireTurnIdentity(
    {
      threadId: notification.params.threadId,
      turnId: notification.params.turnId,
    },
    expected,
    "token.usage",
  );
  return {
    kind: "tokenUsage",
    tokenUsage: tokenUsageFromBreakdown(notification.params.tokenUsage.last),
  };
};

const projectCompletedTurn = (
  turn: typeof turnEffectSchema.Type,
): CodexCompletedTurnProjection => {
  if (turn.status === "inProgress") {
    throw new CodexSessionProtocolFailure(
      "The Codex completed turn is still running.",
      {
        issueCode: "type",
        method: "turn.completed",
        stage: "decode_notification",
      },
    );
  }
  return {
    id: turn.id,
    itemsView: turn.itemsView ?? "full",
    status: turn.status,
  };
};

const parseTurnCompleted = (
  value: unknown,
  expected: CodexTurnIdentity,
): CodexTurnProtocolRecord => {
  const notification = decodeTurnCompletedNotification(value);
  requireTurnIdentity(
    {
      threadId: notification.params.threadId,
      turnId: notification.params.turn.id,
    },
    expected,
    "turn.completed",
  );
  return {
    kind: "completed",
    messages: completedTurnMessages(notification.params.turn),
    turn: projectCompletedTurn(notification.params.turn),
  };
};

export const parseCodexTurnRecord = (
  value: unknown,
  expected: CodexTurnIdentity,
): CodexTurnProtocolRecord | undefined => {
  if (!Predicate.isObject(value)) return;
  const routed = value as {
    readonly id?: unknown;
    readonly method?: unknown;
    readonly params?: unknown;
  };
  const approval = requestIdentity(routed, expected);
  if (approval !== undefined) return approval;
  switch (routed.method) {
    case "turn/started":
      return parseTurnStarted(value, expected);
    case "item/completed":
      return parseCompletedItem(value, expected);
    case "thread/tokenUsage/updated":
      return parseTokenUsage(value, expected);
    case "turn/completed":
      return parseTurnCompleted(value, expected);
    default:
      return;
  }
};

// Official 0.147 gates excludeTurns behind capabilities.experimentalApi; this is adapter compatibility, not a Maia grant.
export const codexSessionInitializeRecord = (maiaVersion: string): string =>
  JSON.stringify({
    id: 0,
    method: "initialize",
    params: {
      capabilities: {
        experimentalApi: true,
      },
      clientInfo: {
        name: "maia_node",
        title: "Maia Node",
        version: maiaVersion,
      },
    },
  });

export type CodexSessionSandboxMode = "read-only" | "workspace-write";

export const codexThreadStartRecord = (
  workingDirectory: string,
  sandbox: CodexSessionSandboxMode = "read-only",
): string =>
  JSON.stringify({
    id: 2,
    method: "thread/start",
    params: {
      approvalPolicy: "never",
      cwd: workingDirectory,
      sandbox,
      serviceName: "maia_node",
    },
  });

export const codexThreadResumeRecord = (
  runtimeThreadId: string,
  sandbox?: CodexSessionSandboxMode,
): string =>
  JSON.stringify({
    id: 2,
    method: "thread/resume",
    params: {
      excludeTurns: true,
      ...(sandbox === undefined ? {} : { sandbox }),
      threadId: runtimeThreadId,
    },
  });

export const codexThreadSetNameRecord = (
  runtimeThreadId: string,
  sessionId: string,
): string =>
  JSON.stringify({
    id: 3,
    method: "thread/name/set",
    params: {
      name: `Maia session ${sessionId}`,
      threadId: runtimeThreadId,
    },
  });

export const codexTurnStartRecord = (
  runtimeThreadId: string,
  input: TurnInput,
): string =>
  JSON.stringify({
    id: 4,
    method: "turn/start",
    params: {
      approvalPolicy: "never",
      input: [{ text: input.text, [textElementsKey]: [], type: "text" }],
      threadId: runtimeThreadId,
    },
  });

export const codexTurnInterruptRecord = (input: {
  readonly threadId: string;
  readonly turnId: string;
}): string =>
  JSON.stringify({
    id: CODEX_TURN_INTERRUPT_REQUEST_ID,
    method: "turn/interrupt",
    params: {
      threadId: input.threadId,
      turnId: input.turnId,
    },
  });

export const codexApprovalDeclineRecord = (
  requestId: number | string,
): string => JSON.stringify({ id: requestId, result: { decision: "decline" } });

export const codexPermissionDeclineRecord = (
  requestId: number | string,
): string =>
  JSON.stringify({
    id: requestId,
    result: { permissions: {}, scope: "turn" },
  });

export { codexPostInitializeRecords as codexSessionPostInitializeRecords } from "./protocol.js";

import {
  type LocalNodeClient,
  MaiaClientError,
  type Session,
  type VoicePiRelayResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import type {
  WorkspaceScope,
  WorkspaceScopeService,
} from "./workspace-scope.js";

export const MAX_VOICE_PROPOSAL_BYTES = 4096;
export const REALTIME_GATEWAY_URL =
  "wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=openai%2Fgpt-realtime-2";

export type SingleSessionClientErrorReason =
  | "bounds_exceeded"
  | "credential_unavailable"
  | "denied"
  | "offline"
  | "protocol_rejected"
  | "saturated"
  | "timed_out";

export class SingleSessionClientError extends Error {
  readonly _tag = "SingleSessionClientError";
  readonly capability: "voice.proposal" | "voice.realtime.token";
  readonly reason: SingleSessionClientErrorReason;

  constructor(input: {
    readonly capability: "voice.proposal" | "voice.realtime.token";
    readonly message: string;
    readonly reason: SingleSessionClientErrorReason;
  }) {
    super(input.message);
    this.name = "SingleSessionClientError";
    this.capability = input.capability;
    this.reason = input.reason;
  }
}

export type RealtimeSetup = {
  readonly expiresAt: number;
  readonly token: string;
  readonly tools: readonly [];
  readonly url: string;
};

export type RealtimeTokenService = {
  readonly issue: () => Effect.Effect<RealtimeSetup, SingleSessionClientError>;
};

export type VoicePiRelayErrorReason =
  | "cancelled"
  | "denied"
  | "offline"
  | "outcome_unknown"
  | "protocol_rejected"
  | "stale"
  | "unavailable";

export class VoicePiRelayError extends Error {
  readonly _tag = "VoicePiRelayError";
  readonly reason: VoicePiRelayErrorReason;
  readonly sessionId?: string;

  constructor(input: {
    readonly message: string;
    readonly reason: VoicePiRelayErrorReason;
    readonly sessionId?: string;
  }) {
    super(input.message);
    this.name = "VoicePiRelayError";
    this.reason = input.reason;
    this.sessionId = input.sessionId;
  }
}

export type VoicePiRelayInput = {
  readonly body: string;
  readonly commandId: string;
  readonly scope: WorkspaceScope;
  readonly sessionId?: string;
};

export type VoicePiRelayService = {
  readonly relay: (
    input: VoicePiRelayInput,
  ) => Effect.Effect<VoicePiRelayResult, VoicePiRelayError>;
};

export type SingleSessionPlatform = {
  readonly piRelay: VoicePiRelayService;
  readonly realtimeAvailability: "desktop-local" | "unavailable";
  readonly realtimeToken: RealtimeTokenService;
  readonly sessionAvailability: "desktop-local" | "unavailable";
  readonly workspaceContext: WorkspaceScopeService;
};

const textEncoder = new TextEncoder();

export const validateVoiceProposal = (input: {
  readonly body: string;
}): Effect.Effect<{ readonly body: string }, SingleSessionClientError> => {
  const bytes = textEncoder.encode(input.body).byteLength;
  return input.body.trim().length > 0 && bytes <= MAX_VOICE_PROPOSAL_BYTES
    ? Effect.succeed(input)
    : Effect.fail(
        new SingleSessionClientError({
          capability: "voice.proposal",
          message:
            "The proposed Pi message is empty or exceeds its byte bound.",
          reason: "bounds_exceeded",
        }),
      );
};

const isExactSetupRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) =>
    ["expiresAt", "token", "tools", "url"].includes(key),
  );

const parseGatewayUrl = (value: unknown): string | undefined =>
  value === REALTIME_GATEWAY_URL ? value : undefined;

const validRealtimeToken = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length >= 16 &&
  value.length <= 512 &&
  /^vcst_[A-Za-z0-9_-]+$/u.test(value);

const validRealtimeExpiry = (
  value: unknown,
  nowSeconds: number,
): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value > nowSeconds &&
  value <= nowSeconds + 5 * 60;

const parseRealtimeSetup = (
  value: unknown,
  nowSeconds: number,
): RealtimeSetup | undefined => {
  if (!isExactSetupRecord(value)) return undefined;
  const { expiresAt, token, tools } = value;
  const url = parseGatewayUrl(value.url);
  if (
    !validRealtimeToken(token) ||
    url === undefined ||
    !Array.isArray(tools) ||
    tools.length > 0 ||
    !validRealtimeExpiry(expiresAt, nowSeconds)
  )
    return undefined;
  return { expiresAt, token, tools: [], url };
};

const invalidRealtimeSetup = (): Effect.Effect<
  never,
  SingleSessionClientError
> =>
  Effect.fail(
    new SingleSessionClientError({
      capability: "voice.realtime.token",
      message: "The native realtime token response was rejected.",
      reason: "protocol_rejected",
    }),
  );

export const validateRealtimeSetup = (
  value: unknown,
  nowSeconds = Math.floor(Date.now() / 1000),
): Effect.Effect<RealtimeSetup, SingleSessionClientError> => {
  const setup = parseRealtimeSetup(value, nowSeconds);
  return setup === undefined ? invalidRealtimeSetup() : Effect.succeed(setup);
};

const relayErrorReason = (error: unknown): VoicePiRelayErrorReason => {
  if (error instanceof VoicePiRelayError) return error.reason;
  if (error instanceof MaiaClientError) {
    const reason =
      error.cause !== null && typeof error.cause === "object"
        ? Reflect.get(error.cause, "reason")
        : undefined;
    if (reason === "outcome_unknown") return "outcome_unknown";
    if (reason === "cancelled_before_dispatch" || error.code === "cancelled")
      return "cancelled";
    if (reason === "storage_conflict") return "stale";
    if (reason === "command_not_implemented") return "unavailable";
    if (reason === "action_denied" || reason === "forbidden") return "denied";
    if (
      reason === "response_invalid" ||
      error.code === "invalid_request" ||
      error.code === "invalid_response"
    )
      return "protocol_rejected";
  }
  return "offline";
};

const relayError = (error: unknown, sessionId?: string): VoicePiRelayError =>
  error instanceof VoicePiRelayError
    ? error
    : new VoicePiRelayError({
        message: "The confirmed Pi relay request failed.",
        reason: relayErrorReason(error),
        sessionId,
      });

let voiceRelaySequence = 0;
const nextRelayMessageId = (operation: "resolve" | "send"): string => {
  voiceRelaySequence = (voiceRelaySequence + 1) % 1_000_000_000;
  const random = globalThis.crypto?.randomUUID?.().replaceAll("-", "");
  return `voice_pi_relay_${operation}_${random ?? `${Date.now().toString(36)}_${String(voiceRelaySequence)}`}`;
};

const MAXIMUM_SESSION_RESOLUTION_PAGES = 4;

type SessionResolutionInput = {
  readonly afterCursor: string;
  readonly candidate?: Session;
  readonly client: LocalNodeClient;
  readonly remainingPages: number;
  readonly scope: WorkspaceScope;
  readonly signal?: AbortSignal;
};

const matchesRelayScope = (session: Session, scope: WorkspaceScope): boolean =>
  session.workspaceId === scope.workspace.id &&
  session.runtime === "pi" &&
  session.profile === "pi-rpc" &&
  session.state === "running";

const unresolvedPiSession = (): never => {
  throw new VoicePiRelayError({
    message: "The active Workspace does not have one exact running Pi Session.",
    reason: "unavailable",
  });
};

const resolvePiSessionPage = async (
  input: SessionResolutionInput,
): Promise<string> => {
  const result = await input.client.listSessions(
    {
      afterCursor: input.afterCursor,
      limit: 100,
      projectId: input.scope.workspace.projectId,
    },
    { messageId: nextRelayMessageId("resolve"), signal: input.signal },
  );
  const candidates = [
    ...(input.candidate === undefined ? [] : [input.candidate]),
    ...result.items.filter((session) =>
      matchesRelayScope(session, input.scope),
    ),
  ];
  if (candidates.length > 1) return unresolvedPiSession();
  if (result.nextCursor === undefined)
    return candidates[0]?.id ?? unresolvedPiSession();
  if (input.remainingPages <= 1) return unresolvedPiSession();
  return resolvePiSessionPage({
    ...input,
    afterCursor: result.nextCursor,
    candidate: candidates[0],
    remainingPages: input.remainingPages - 1,
  });
};

const resolvePiSession = (
  client: LocalNodeClient,
  scope: WorkspaceScope,
  signal?: AbortSignal,
): Promise<string> =>
  resolvePiSessionPage({
    afterCursor: "0",
    client,
    remainingPages: MAXIMUM_SESSION_RESOLUTION_PAGES,
    scope,
    signal,
  });

export const makeVoicePiRelayService = (
  client: LocalNodeClient,
): VoicePiRelayService => ({
  relay: (input) => {
    let sessionId = input.sessionId;
    return Effect.tryPromise({
      catch: (error) => relayError(error, sessionId),
      try: async (signal) => {
        sessionId ??= await resolvePiSession(client, input.scope, signal);
        return client.relayVoiceToPi(
          {
            body: input.body,
            commandId: input.commandId,
            expectedContextRevision: input.scope.context.contextRevision,
            expectedWorkspaceRevision: input.scope.workspace.revision,
            sessionId,
            workspaceId: input.scope.workspace.id,
          },
          { messageId: nextRelayMessageId("send"), signal },
        );
      },
    });
  },
});

export const unavailableVoicePiRelayService: VoicePiRelayService = {
  relay: () =>
    Effect.fail(
      new VoicePiRelayError({
        message:
          "Pi relay is available only in the reviewed Maia Desktop host.",
        reason: "unavailable",
      }),
    ),
};

export const unavailableRealtimeTokenService: RealtimeTokenService = {
  issue: () =>
    Effect.fail(
      new SingleSessionClientError({
        capability: "voice.realtime.token",
        message:
          "Realtime voice is available only in the reviewed Maia Desktop host.",
        reason: "offline",
      }),
    ),
};

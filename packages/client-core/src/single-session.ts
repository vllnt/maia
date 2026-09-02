import { Effect } from "effect";

import type { WorkspaceScopeService } from "./workspace-scope.js";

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

export type SingleSessionPlatform = {
  readonly realtimeAvailability: "desktop-local" | "unavailable";
  readonly realtimeToken: RealtimeTokenService;
  readonly sessionAvailability: "desktop-local" | "unavailable";
  /**
   * Added before UI adoption so current consumers remain source-compatible.
   * New scoped work must fail closed when this service is absent.
   */
  readonly workspaceContext?: WorkspaceScopeService;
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

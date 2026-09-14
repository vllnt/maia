import {
  makeVoiceOrchestratorService,
  makeVoicePiRelayService,
  type RealtimeTokenService,
  SingleSessionClientError,
  type SingleSessionClientErrorReason,
  type SingleSessionPlatform,
  unavailableRealtimeTokenService,
  unavailableVoiceOrchestratorService,
  unavailableVoicePiRelayService,
  validateRealtimeSetup,
} from "@maiaos/client-core/single-session";
import { unavailableWorkspaceScopeService } from "@maiaos/client-core/workspace-scope";
import { createVoiceOrchestratorClient } from "@maiaos/sdk/voice-orchestrator";
import { createVoicePiRelayClient } from "@maiaos/sdk/voice-pi-relay";
import { invoke } from "@tauri-apps/api/core";
import { Effect } from "effect";

import {
  type DesktopTerminalInvoke,
  makeDesktopTerminalTransport,
} from "./desktop-terminal.ts";
import { makeDesktopWorkspaceScopeService } from "./desktop-workspace.ts";

export const desktopVoiceBridgePolicy = {
  deadlineMs: 5500,
  maximumSetupBytes: 2 * 1024,
} as const;

export type DesktopVoiceInvoke = <T>(
  command: "voice_realtime_token",
  parameters?: Record<string, never>,
) => Promise<T>;

const nativeReason = (error: unknown): SingleSessionClientErrorReason => {
  const reason =
    error !== null && typeof error === "object"
      ? Reflect.get(error, "reason")
      : undefined;
  switch (reason) {
    case "bounds_exceeded":
      return "bounds_exceeded";
    case "credential_unavailable":
      return "credential_unavailable";
    case "request_denied":
    case "platform_unsupported":
      return "denied";
    case "response_invalid":
      return "protocol_rejected";
    case "saturated":
      return "saturated";
    default:
      return "offline";
  }
};

const clientError = (
  message: string,
  reason: SingleSessionClientErrorReason,
): SingleSessionClientError =>
  new SingleSessionClientError({
    capability: "voice.realtime.token",
    message,
    reason,
  });

const requestNativeSetup = (invokeNative: DesktopVoiceInvoke) =>
  Effect.tryPromise({
    catch: (error) =>
      clientError(
        "The native realtime voice token request failed.",
        nativeReason(error),
      ),
    try: () => invokeNative<unknown>("voice_realtime_token", {}),
  });

const validateNativeSetup = (value: unknown) =>
  Effect.try({
    catch: () =>
      clientError(
        "The native realtime token response could not be bounded.",
        "protocol_rejected",
      ),
    try: () => new TextEncoder().encode(JSON.stringify(value)).byteLength,
  }).pipe(
    Effect.flatMap((bytes) =>
      bytes <= desktopVoiceBridgePolicy.maximumSetupBytes
        ? validateRealtimeSetup(value)
        : Effect.fail(
            clientError(
              "The native realtime token response is oversized.",
              "bounds_exceeded",
            ),
          ),
    ),
  );

const issueRealtimeToken = (invokeNative: DesktopVoiceInvoke) =>
  requestNativeSetup(invokeNative).pipe(
    Effect.flatMap(validateNativeSetup),
    Effect.timeoutOrElse({
      duration: desktopVoiceBridgePolicy.deadlineMs,
      orElse: () =>
        Effect.fail(
          clientError(
            "The native realtime token request timed out.",
            "timed_out",
          ),
        ),
    }),
  );

export const makeDesktopRealtimeTokenService = (
  invokeNative: DesktopVoiceInvoke,
): RealtimeTokenService => ({
  issue: () => issueRealtimeToken(invokeNative),
});

export const makeDesktopVoicePiRelayService = (
  invokeNative: DesktopTerminalInvoke,
) =>
  makeVoicePiRelayService(
    createVoicePiRelayClient(makeDesktopTerminalTransport(invokeNative)),
  );

const tauriAvailable = (): boolean => "__TAURI_INTERNALS__" in globalThis;

export const makeDesktopSingleSessionPlatform = (
  voiceInvoke: DesktopVoiceInvoke,
  nodeInvoke: DesktopTerminalInvoke,
): SingleSessionPlatform => {
  const transport = makeDesktopTerminalTransport(nodeInvoke);
  return {
    orchestrator: makeVoiceOrchestratorService(
      createVoiceOrchestratorClient(transport),
    ),
    piRelay: makeVoicePiRelayService(createVoicePiRelayClient(transport)),
    realtimeAvailability: "desktop-local",
    realtimeToken: makeDesktopRealtimeTokenService(voiceInvoke),
    sessionAvailability: "unavailable",
    workspaceContext: makeDesktopWorkspaceScopeService(nodeInvoke),
  };
};

export const createDesktopSingleSessionPlatform = (): SingleSessionPlatform =>
  tauriAvailable()
    ? makeDesktopSingleSessionPlatform(invoke, invoke)
    : {
        orchestrator: unavailableVoiceOrchestratorService,
        piRelay: unavailableVoicePiRelayService,
        realtimeAvailability: "unavailable",
        realtimeToken: unavailableRealtimeTokenService,
        sessionAvailability: "unavailable",
        workspaceContext: unavailableWorkspaceScopeService,
      };

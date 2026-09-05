import {
  makeTerminalClientService,
  type TerminalClientService,
} from "@maiaos/client-core/terminal";
import { unavailableTerminalClient } from "@maiaos/client-core/terminal-unavailable";
import { createLocalNodeClient, type MaiaTransport } from "@maiaos/sdk";
import { invoke } from "@tauri-apps/api/core";

export const desktopTerminalBridgePolicy = {
  deadlineMs: 5000,
  maximumRequestBytes: 512 * 1024,
} as const;

export type DesktopTerminalPlatform = {
  readonly availability: "desktop-local" | "unavailable";
  readonly service: TerminalClientService;
};

export type DesktopTerminalInvoke = <T>(
  command: "terminal_cancel" | "terminal_request",
  parameters: Record<string, unknown>,
) => Promise<T>;

const requestId = (): string => {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return `renderer_${Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")}`;
};

const encodedRequestSize = (envelope: unknown): number =>
  new TextEncoder().encode(JSON.stringify(envelope)).byteLength;

const admitDesktopTerminalRequest = (
  envelope: unknown,
  signal?: AbortSignal,
): void => {
  if (
    encodedRequestSize(envelope) >
    desktopTerminalBridgePolicy.maximumRequestBytes
  )
    throw new RangeError(
      "The terminal renderer request exceeds its byte bound.",
      {
        cause: { reason: "bounds_exceeded" },
      },
    );
  if (signal?.aborted === true)
    throw new Error("The request was cancelled before dispatch.", {
      cause: { reason: "cancelled_before_dispatch" },
    });
};

const makeDesktopTerminalRequest =
  (invokeNative: DesktopTerminalInvoke): MaiaTransport["request"] =>
  async (envelope, options) => {
    admitDesktopTerminalRequest(envelope, options?.signal);
    const currentRequestId = requestId();
    const cancel = () => {
      void invokeNative("terminal_cancel", {
        requestId: currentRequestId,
      }).catch(() => false);
    };
    options?.signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await invokeNative("terminal_request", {
        deadlineMs: desktopTerminalBridgePolicy.deadlineMs,
        envelope,
        requestId: currentRequestId,
      });
    } finally {
      options?.signal?.removeEventListener("abort", cancel);
    }
  };

export const makeDesktopTerminalTransport = (
  invokeNative: DesktopTerminalInvoke,
): MaiaTransport => ({ request: makeDesktopTerminalRequest(invokeNative) });

const tauriAvailable = (): boolean => "__TAURI_INTERNALS__" in globalThis;

export const createDesktopTerminalPlatform = (): DesktopTerminalPlatform =>
  tauriAvailable()
    ? {
        availability: "desktop-local",
        service: makeTerminalClientService(
          createLocalNodeClient(makeDesktopTerminalTransport(invoke)),
        ),
      }
    : { availability: "unavailable", service: unavailableTerminalClient };

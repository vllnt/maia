import {
  makeNodeStatusClientService,
  type NodeStatusPlatform,
  unavailableNodeStatusClient,
} from "@maiaos/client-core/node-status";
import { createLocalNodeClient, type MaiaTransport } from "@maiaos/sdk";
import { invoke } from "@tauri-apps/api/core";

import { nextCompactId, runEffectSync } from "../runtime/index.ts";

export const desktopNodeStatusBridgePolicy = {
  deadlineMs: 5000,
  maximumRequestBytes: 2 * 1024,
  maximumResponseBytes: 128 * 1024,
} as const;

export type DesktopNodeStatusInvoke = <T>(
  command: "node_status" | "terminal_cancel",
  parameters: Record<string, unknown>,
) => Promise<T>;

const bridgeError = (
  message: string,
  reason: "bounds_exceeded" | "cancelled_before_dispatch" | "request_denied",
): Error => Object.assign(new Error(message), { reason });

const encodedSize = (value: unknown): number => {
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error("Value is not JSON.");
    return new TextEncoder().encode(encoded).byteLength;
  } catch {
    throw bridgeError(
      "The node status bridge value could not be bounded.",
      "bounds_exceeded",
    );
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isNodeStatusEnvelope = (envelope: unknown): boolean => {
  if (!isRecord(envelope)) return false;
  const payload = envelope.payload;
  if (!isRecord(payload)) return false;
  const parameters = payload.parameters;
  return (
    envelope.kind === "request" &&
    payload.method === "node.status" &&
    isRecord(parameters) &&
    Object.keys(parameters).length === 0
  );
};

const requestId = (): string => runEffectSync(nextCompactId("renderer"));

const admitRequest = (envelope: unknown, signal?: AbortSignal): void => {
  if (!isNodeStatusEnvelope(envelope))
    throw bridgeError(
      "The native node status bridge denied this method.",
      "request_denied",
    );
  if (encodedSize(envelope) > desktopNodeStatusBridgePolicy.maximumRequestBytes)
    throw bridgeError(
      "The node status renderer request exceeds its byte bound.",
      "bounds_exceeded",
    );
  if (signal?.aborted === true)
    throw bridgeError(
      "The node status request was cancelled before dispatch.",
      "cancelled_before_dispatch",
    );
};

const requestNodeStatus =
  (invokeNative: DesktopNodeStatusInvoke): MaiaTransport["request"] =>
  async (envelope, options) => {
    admitRequest(envelope, options?.signal);
    const currentRequestId = requestId();
    const cancel = () => {
      void invokeNative("terminal_cancel", {
        requestId: currentRequestId,
      }).catch(() => false);
    };
    options?.signal?.addEventListener("abort", cancel, { once: true });
    try {
      const response = await invokeNative<unknown>("node_status", {
        deadlineMs: desktopNodeStatusBridgePolicy.deadlineMs,
        envelope,
        requestId: currentRequestId,
      });
      if (
        encodedSize(response) >
        desktopNodeStatusBridgePolicy.maximumResponseBytes
      )
        throw bridgeError(
          "The native node status response exceeds its byte bound.",
          "bounds_exceeded",
        );
      return response;
    } finally {
      options?.signal?.removeEventListener("abort", cancel);
    }
  };

export const makeDesktopNodeStatusTransport = (
  invokeNative: DesktopNodeStatusInvoke,
): MaiaTransport => ({ request: requestNodeStatus(invokeNative) });

export const makeDesktopNodeStatusPlatform = (
  invokeNative: DesktopNodeStatusInvoke,
): NodeStatusPlatform => ({
  availability: "desktop-local",
  service: makeNodeStatusClientService(
    createLocalNodeClient(makeDesktopNodeStatusTransport(invokeNative)),
  ),
});

const tauriAvailable = (): boolean => "__TAURI_INTERNALS__" in globalThis;

export const createDesktopNodeStatusPlatform = (): NodeStatusPlatform =>
  tauriAvailable()
    ? makeDesktopNodeStatusPlatform(invoke)
    : { availability: "unavailable", service: unavailableNodeStatusClient };

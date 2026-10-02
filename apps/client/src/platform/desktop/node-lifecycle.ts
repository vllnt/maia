import {
  type NodeLifecycle,
  NodeLifecycleError,
  type NodeLifecycleState,
} from "@maiaos/client-core/boot";
import { invoke } from "@tauri-apps/api/core";
import { Effect } from "effect";

export type DesktopLifecycleInvoke = (
  command: "node_lifecycle_start" | "node_lifecycle_status",
) => Promise<unknown>;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= 128
    ? value
    : undefined;

/**
 * Reads the host's tagged lifecycle record. Anything it does not recognize
 * is `unavailable`, never ready: readiness comes from the host alone.
 */
export const parseLifecycleState = (value?: unknown): NodeLifecycleState => {
  if (value === null || typeof value !== "object")
    return { reason: "invalid_response", state: "unavailable" };
  const state: unknown = Reflect.get(value, "state");
  const reason = text(Reflect.get(value, "reason")) ?? "unknown";
  if (state === "detecting" || state === "starting") return { state };
  if (state === "failed" || state === "unavailable") return { reason, state };
  const instanceId = text(Reflect.get(value, "instanceId"));
  return state === "ready" && instanceId !== undefined
    ? { instanceId, state: "ready" }
    : { reason: "invalid_response", state: "unavailable" };
};

const call = (
  invokeNative: DesktopLifecycleInvoke,
  command: Parameters<DesktopLifecycleInvoke>[0],
) =>
  Effect.tryPromise({
    catch: () =>
      new NodeLifecycleError({
        message: "The Desktop host did not answer the lifecycle request.",
      }),
    try: () => invokeNative(command),
  }).pipe(Effect.map(parseLifecycleState));

/** The two native lifecycle commands, lifted into Effect. */
export const makeDesktopNodeLifecycle = (
  invokeNative: DesktopLifecycleInvoke,
): NodeLifecycle => ({
  start: call(invokeNative, "node_lifecycle_start"),
  status: call(invokeNative, "node_lifecycle_status"),
});

/** Outside the Desktop host there is no Node to supervise. */
export const createDesktopNodeLifecycle = (): NodeLifecycle | undefined =>
  "__TAURI_INTERNALS__" in globalThis
    ? makeDesktopNodeLifecycle((command) => invoke(command))
    : undefined;

import {
  type NodeLifecycle,
  NodeLifecycleError,
  type NodeLifecycleState,
} from "@maiaos/client-core/boot";
import {
  readShellNodeLifecycle,
  reportShellReady,
  type ShellLifecycleInvoke,
  startShellNode,
} from "@maiaos/sdk/shell";
import { invoke } from "@tauri-apps/api/core";
import { Effect } from "effect";

/** The Desktop host's boot commands: the SDK's shell contract. */
export type DesktopLifecycleInvoke = ShellLifecycleInvoke;

/** One SDK lifecycle call, lifted into Effect; the SDK decodes the host's record. */
const lifted = (call: () => Promise<NodeLifecycleState>) =>
  Effect.tryPromise({
    catch: () =>
      new NodeLifecycleError({
        message: "The Desktop host did not answer the lifecycle request.",
      }),
    try: call,
  });

/** The SDK's two lifecycle calls over the Desktop bridge, lifted into Effect. */
export const makeDesktopNodeLifecycle = (
  invokeNative: DesktopLifecycleInvoke,
): NodeLifecycle => ({
  start: lifted(() => startShellNode(invokeNative)),
  status: lifted(() => readShellNodeLifecycle(invokeNative)),
});

/** Outside the Desktop host there is no Node to supervise. */
export const createDesktopNodeLifecycle = (): NodeLifecycle | undefined =>
  "__TAURI_INTERNALS__" in globalThis
    ? makeDesktopNodeLifecycle((command) => invoke(command))
    : undefined;

/**
 * Tells the host that this renderer mounted, through the SDK's ready report,
 * so a self-update follower can confirm the build booted. A refusal logs a
 * warning: readiness is a signal for the follower, not a state of the app.
 */
export const makeDesktopReadySignal = (
  invokeNative: DesktopLifecycleInvoke,
): Effect.Effect<void> =>
  Effect.tryPromise(() => reportShellReady(invokeNative)).pipe(
    Effect.catch(() =>
      Effect.logWarning("The Desktop host did not record the renderer ready."),
    ),
  );

/** Outside the Desktop host there is no follower to tell. */
export const createDesktopReadySignal = (): Effect.Effect<void> | undefined =>
  "__TAURI_INTERNALS__" in globalThis
    ? makeDesktopReadySignal((command) => invoke(command))
    : undefined;

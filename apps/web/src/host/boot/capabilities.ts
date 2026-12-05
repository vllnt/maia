import {
  readShellCapabilities,
  type ShellCapabilities,
  type ShellLifecycleInvoke,
} from "@maiaos/sdk/shell";
import { Effect } from "effect";

/**
 * Which host runs the page (D-381): a browser tab, or a shell that loads the
 * static export as local content and reaches the Node through its bridge.
 * The host seam reads this and no screen does; screens read the shell's
 * capabilities.
 */
export type HostKind = "browser" | "shell";

/** Which bridge adapter speaks to the shell of a window. */
export type ShellBridgeKind = "message" | "tauri";

/**
 * The bridge adapter of a window's shell, from the mark the shell sets on
 * the window it loads the export into, and none in a browser: a shell over a
 * native message handler sets the neutral `__MAIA_SHELL__`, Desktop's webview
 * framework sets its own. Nothing else sets them.
 */
export const bridgeKindOf = (window: object): ShellBridgeKind | undefined => {
  if ("__MAIA_SHELL__" in window) return "message";
  if ("__TAURI_INTERNALS__" in window) return "tauri";
  return undefined;
};

/** The host of a window, from the marks a shell sets. */
export const hostKindOf = (window: object): HostKind =>
  bridgeKindOf(window) === undefined ? "browser" : "shell";

/** Every capability absent: a browser, and a shell that refused the read. */
export const NO_CAPABILITIES: ShellCapabilities = {
  channel: "stable",
  folderPicker: false,
  nodeService: false,
  nodeServiceInstalled: false,
  pairing: false,
  secretEntry: false,
};

/**
 * Asks the shell once, at boot, what it offers, through the SDK's read. A
 * refusal (a shell without the command) reads as every capability absent,
 * which gives the terminal tier: the page asks no second time.
 */
export const capabilitiesAtBoot = (
  invoke: ShellLifecycleInvoke,
): Effect.Effect<ShellCapabilities> =>
  Effect.tryPromise(() => readShellCapabilities(invoke)).pipe(
    Effect.orElseSucceed(() => NO_CAPABILITIES),
  );

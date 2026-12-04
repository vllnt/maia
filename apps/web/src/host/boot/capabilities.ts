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

/** The shell marks the window it loads the export into; nothing else sets this. */
const SHELL_MARK = "__TAURI_INTERNALS__";

/** The host of a window, from the one mark a shell sets. */
export const hostKindOf = (window: object): HostKind =>
  SHELL_MARK in window ? "shell" : "browser";

/** Every capability absent: a browser, and a shell that refused the read. */
export const NO_CAPABILITIES: ShellCapabilities = {
  folderPicker: false,
  nodeService: false,
  nodeServiceInstalled: false,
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

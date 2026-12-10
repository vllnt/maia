import type { ShellCapabilities } from "@maiaos/sdk/shell";

import { bootDetailsOf } from "./details";
import type { BootState } from "./program";

/**
 * What the boot screen says while the page has no Node: one plain sentence,
 * and the details a technical person may copy. The screen adds Try again.
 */
export type BootScreenText = {
  readonly details: string;
  readonly line: string;
  /** The pairing form, while a shell that pairs holds no credential. */
  readonly pairing?: {
    /** Why the last pairing failed, in plain words. */
    readonly failure?: string;
    readonly pending: boolean;
  };
};

/** The shell's reasons in plain words; a reason a newer shell adds reads as the generic line. */
const REASONS: Readonly<Record<string, string>> = {
  ["executable_invalid"]: "Maia's program on this computer is damaged.",
  ["exited_after_ready"]: "Maia stopped unexpectedly.",
  ["exited_before_ready"]: "Maia stopped while it was starting.",
  ["identity_mismatch"]: "Maia started, but this window could not reach it.",
  ["install_failed"]: "Maia could not finish setting up on this computer.",
  ["invalid_request"]: "The app refused this window's request.",
  ["invalid_response"]: "The app's answer could not be read.",
  ["node_not_running"]: "Maia is not running on this computer.",
  ["platform_unsupported"]: "Maia cannot run on this computer.",
  ["profile_invalid"]: "The profile this app was opened with is not valid.",
  ["readiness_invalid"]: "Maia did not start correctly.",
  ["readiness_timeout"]: "Maia took too long to start.",
  ["spawn_failed"]: "Maia could not start on this computer.",
  ["transport_failure"]: "The app did not answer.",
};

const reasonText = (reason: string) =>
  REASONS[reason] ?? "Maia could not start.";

/** Where a pairing code comes from, for the folded details. */
const PAIRING_DETAILS = [
  "This device reaches a Maia Node by pairing.",
  "On the computer that runs the Node, run: maia node pair --role operator",
  "Type the Node's address (https://<name> or http://<address>:<port>) and the one-time code it printed.",
].join("\n");

/** The pairing form's words and the last failure; the command stays in the details. */
const pairingScreenOf = (
  state: Extract<BootState, { readonly step: "pairing" }>,
): BootScreenText => ({
  details: PAIRING_DETAILS,
  line: "Pair this device with your Maia Node: type its address and a one-time pairing code.",
  pairing: {
    ...(state.failure === undefined ? {} : { failure: state.failure }),
    pending: state.pending === true,
  },
});

/**
 * The boot screen's words for a state. None while the Node is ready, or while
 * the shell still looks for it, installs or starts it: the page shows its
 * shape then. Never a command as the main action.
 */
export const bootScreenOf = (
  state: BootState,
  capabilities: ShellCapabilities,
  profile?: string,
): BootScreenText | undefined => {
  if (state.step === "pairing") return pairingScreenOf(state);
  switch (state.step) {
    case "failed":
    case "unavailable":
      return {
        details: bootDetailsOf(state, capabilities, profile),
        line: reasonText(state.reason),
      };
    case "missing":
      return {
        details: bootDetailsOf(state, capabilities, profile),
        line: reasonText("node_not_running"),
      };
    case "looking":
    case "ready":
    case "starting":
      return undefined;
  }
};

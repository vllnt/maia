import type { ShellCapabilities } from "@maiaos/sdk/shell";

import { type BootAction, bootActionOf } from "./commands";
import type { BootState } from "./program";

/** What the boot screen says while the page has no Node: a heading, why, and the way to start one when none runs. */
export type BootScreenText = {
  readonly action?: BootAction;
  readonly line: string;
  /** The pairing form, while a shell that pairs holds no credential. */
  readonly pairing?: {
    /** Why the last pairing failed, in plain words. */
    readonly failure?: string;
    readonly pending: boolean;
  };
  readonly title: string;
};

/** The shell's reasons in plain words; a reason a newer shell adds reads as the generic line. */
const REASONS: Readonly<Record<string, string>> = {
  ["executable_invalid"]: "The Maia Node program on this machine is not valid.",
  ["exited_after_ready"]: "The Maia Node stopped.",
  ["exited_before_ready"]: "The Maia Node stopped before it was ready.",
  ["identity_mismatch"]:
    "The Node that answered is not the one this window expected.",
  ["invalid_request"]: "The app refused this window's request.",
  ["invalid_response"]: "The app's answer could not be read.",
  ["platform_unsupported"]: "This machine cannot run the Maia Node.",
  ["profile_invalid"]: "The profile name is not valid.",
  ["readiness_invalid"]: "The Maia Node's readiness report was not valid.",
  ["readiness_timeout"]: "The Maia Node did not get ready within a minute.",
  ["spawn_failed"]: "The Maia Node program could not start.",
  ["transport_failure"]: "The app did not answer.",
};

const reasonText = (reason: string) =>
  REASONS[reason] ?? "Something stopped the Maia Node from starting.";

/** The pairing form's words: how to get a code, and the last failure. */
const pairingScreenOf = (
  state: Extract<BootState, { readonly step: "pairing" }>,
): BootScreenText => ({
  line: "Run maia node pair on the computer that runs the Node, then type its address and the code it printed.",
  pairing: {
    ...(state.failure === undefined ? {} : { failure: state.failure }),
    pending: state.pending === true,
  },
  title: "Pair with a Maia Node",
});

/**
 * The boot screen's words for a state. None while the Node is ready, or while
 * the shell still looks for it or starts it: the page shows its shape then.
 */
export const bootScreenOf = (
  state: BootState,
  capabilities: ShellCapabilities,
  profile?: string,
): BootScreenText | undefined => {
  if (state.step === "pairing") return pairingScreenOf(state);
  switch (state.step) {
    case "failed":
      return {
        line: reasonText(state.reason),
        title: "The Maia Node could not start",
      };
    case "missing":
      return {
        action: bootActionOf(capabilities, profile),
        line: "No Maia Node runs on this machine yet.",
        title: "Start the Maia Node",
      };
    case "unavailable":
      return {
        action: bootActionOf(capabilities, profile),
        line: reasonText(state.reason),
        title: "The Maia Node is not available",
      };
    case "looking":
    case "ready":
    case "starting":
      return undefined;
  }
};

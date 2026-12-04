import type { ShellCapabilities } from "@maiaos/sdk/shell";

import type { BootState } from "./program";

/** What the details name in place of a profile the shell did not name. */
export const PROFILE_PLACEHOLDER = "<profile>";

const serviceOf = (capabilities: ShellCapabilities): string => {
  if (!capabilities.nodeService) return "not confirmed";
  return capabilities.nodeServiceInstalled ? "installed" : "not installed";
};

/**
 * The text "Copy details" gives a technical person, and the collapsed
 * details show: what the shell reported, then the commands that check or
 * start the Node by hand. Never the screen's main action: the shell
 * installs and starts the Node itself, and Try again asks it to again.
 */
export const bootDetailsOf = (
  state: BootState,
  capabilities: ShellCapabilities,
  profile?: string,
): string => {
  const named = profile ?? PROFILE_PLACEHOLDER;
  return [
    `Maia Node: ${state.step}`,
    `Reason: ${"reason" in state ? state.reason : "node_not_running"}`,
    `Profile: ${profile ?? "not named by the app"}`,
    `Node service: ${serviceOf(capabilities)}`,
    "",
    "To check or start the Node from a terminal:",
    `maia-node service show --profile ${named}`,
    `maia-node --desktop --profile ${named}`,
  ].join("\n");
};

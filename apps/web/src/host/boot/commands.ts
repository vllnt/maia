import type { ShellCapabilities } from "@maiaos/sdk/shell";

/** What the lines show in place of a profile the shell did not name. */
export const PROFILE_PLACEHOLDER = "<profile>";

/** The line under the steps when the lines carry the placeholder. */
export const PROFILE_NOTE = "Use the profile this app was opened with.";

/** One copyable line and what it does. */
export type CommandLine = {
  readonly command: string;
  readonly does: string;
};

/**
 * What the boot screen offers when no Node runs on this machine: an
 * optional line to read first, the lines to copy, and lines folded under
 * them. The screen adds Retry to every tier.
 */
export type BootAction = {
  readonly fold?: {
    readonly label: string;
    readonly steps: readonly CommandLine[];
  };
  readonly kind: "installed" | "service" | "terminal";
  readonly lead?: string;
  /** A line under the steps: which profile to type, when the shell named none. */
  readonly note?: string;
  readonly steps: readonly CommandLine[];
};

const showOf = (profile: string): CommandLine => ({
  command: `maia-node service show --profile ${profile}`,
  does: "Shows whether the service is installed and running.",
});

const serviceOf = (profile: string): BootAction => {
  const install = `maia-node service install --profile ${profile}`;
  return {
    fold: {
      label: "Check or remove the service",
      steps: [
        showOf(profile),
        {
          command: `maia-node service remove --profile ${profile} --yes`,
          does: "Removes the service.",
        },
      ],
    },
    kind: "service",
    lead: "Install the Maia Node program first: maia-node release install, then maia-node release use.",
    steps: [
      { command: install, does: "Shows what it will set up." },
      {
        command: `${install} --yes`,
        does: "Installs it: the Node then starts at login and restarts after a failure.",
      },
    ],
  };
};

const actionFor = (
  capabilities: ShellCapabilities,
  profile: string,
): BootAction => {
  if (capabilities.nodeServiceInstalled)
    return {
      kind: "installed",
      lead: "The Node service is installed but not running.",
      steps: [showOf(profile)],
    };
  if (capabilities.nodeService) return serviceOf(profile);
  return {
    kind: "terminal",
    steps: [
      {
        command: `maia-node --desktop --profile ${profile}`,
        does: "Starts Maia on this machine for this window.",
      },
    ],
  };
};

/**
 * The boot screen's action for a Node that does not run, chosen by what the
 * shell reported and never by its platform:
 * - `installed`: the service is there but not running, so check it;
 * - `service`: terminal steps that install the service, with a check and an undo folded under them;
 * - `terminal`: the one line that starts the Node for this window.
 * Every line names a profile, since `--desktop` without it would not
 * attach this window: the one the shell named, or the `<profile>`
 * placeholder and a note when it named none. A guess such as `default`
 * would start a Node this window never reaches.
 */
export const bootActionOf = (
  capabilities: ShellCapabilities,
  profile?: string,
): BootAction => {
  const action = actionFor(capabilities, profile ?? PROFILE_PLACEHOLDER);
  return profile === undefined ? { ...action, note: PROFILE_NOTE } : action;
};

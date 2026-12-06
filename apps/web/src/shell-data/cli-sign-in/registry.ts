import { type ConnectionExecutor, EXECUTOR_IDS } from "@maiaos/sdk";

import type { DetectedCli } from "../../preview-shell/settings";

/**
 * How a person signs a new account in for each CLI Maia runs: a device
 * code the Node starts (the page shows the code), or a terminal on the
 * Node's machine where the Node starts no sign-in. Adding a CLI adds one
 * entry here.
 */
const SIGN_IN: Readonly<
  Record<
    ConnectionExecutor,
    {
      readonly command: string;
      readonly kind: "device-code" | "terminal";
      readonly prefix: string;
    }
  >
> = {
  [EXECUTOR_IDS.claudeCode]: {
    command: "maia login claude",
    kind: "terminal",
    prefix: "claude",
  },
  [EXECUTOR_IDS.codex]: {
    command: "maia login codex --device-code",
    kind: "device-code",
    prefix: "codex",
  },
};

/** The first `<prefix>-<n>` no account holds, as `maia login` names one. */
const nextFreeName = (prefix: string, taken: ReadonlySet<string>): string => {
  const candidate = (index: number): string => {
    const name = `${prefix}-${String(index)}`;
    return taken.has(name) ? candidate(index + 1) : name;
  };
  return candidate(1);
};

/** How the row of an installed CLI signs a new account in; none for a CLI that is missing or one Maia does not sign in. */
export const signInOf = (
  executorId: string,
  installed: boolean,
  taken: ReadonlySet<string>,
): DetectedCli["signIn"] => {
  const entry = Object.entries(SIGN_IN).find(([id]) => id === executorId)?.[1];
  if (!installed || entry === undefined) return undefined;
  return entry.kind === "terminal"
    ? { command: entry.command, kind: "terminal" }
    : {
        command: entry.command,
        kind: "device-code",
        name: nextFreeName(entry.prefix, taken),
      };
};

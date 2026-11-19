import { EXECUTOR_IDS, type VendorExecutorId } from "@maiaos/protocol";

export type VendorFacts = {
  /** The binary a person runs and the Node probes for. */
  readonly command: string;
  /** What a person reads in messages and status. */
  readonly label: string;
  /** The vendor's npm package, URL-encoded for the registry path. */
  readonly npmPackage: string;
  /** The vendor's own command that installs its newest build; Maia never runs it. */
  readonly updateCommand: string;
};

/** What Maia knows about each vendor CLI it launches, by executor id. */
export const VENDOR_FACTS = {
  [EXECUTOR_IDS.claudeCode]: {
    command: "claude",
    label: "Claude Code",
    npmPackage: "@anthropic-ai%2Fclaude-code",
    updateCommand: "claude update",
  },
  [EXECUTOR_IDS.codex]: {
    command: "codex",
    label: "Codex",
    npmPackage: "@openai%2Fcodex",
    updateCommand: "codex update",
  },
} as const satisfies Record<VendorExecutorId, VendorFacts>;

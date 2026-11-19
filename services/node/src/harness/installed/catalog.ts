import { EXECUTOR_IDS } from "@maiaos/protocol";

export type InstalledHarnessId =
  "codex" | "cursor" | "grok" | "mistral-vibe" | typeof EXECUTOR_IDS.pi;

export type InstalledHarnessDisplayName =
  "Codex" | "Cursor" | "Grok" | "Mistral Vibe" | "Pi";

export type InstalledHarnessCatalogEntry = {
  readonly displayName: InstalledHarnessDisplayName;
  readonly executableNames: readonly [string, ...string[]];
  readonly id: InstalledHarnessId;
  readonly versionArguments: readonly [string, ...string[]];
};

// Detection is intentionally a closed catalog. Filesystem/PATH enumeration
// never creates new harness identities or executable candidates.
export const installedHarnessCatalog = [
  {
    displayName: "Codex",
    executableNames: ["codex"],
    id: "codex",
    versionArguments: ["--version"],
  },
  {
    displayName: "Cursor",
    executableNames: ["cursor-agent"],
    id: "cursor",
    versionArguments: ["--version"],
  },
  {
    displayName: "Grok",
    executableNames: ["grok"],
    id: "grok",
    versionArguments: ["version", "--json"],
  },
  {
    displayName: "Mistral Vibe",
    executableNames: ["vibe", "mistral-vibe"],
    id: "mistral-vibe",
    versionArguments: ["--version"],
  },
  {
    displayName: "Pi",
    executableNames: [EXECUTOR_IDS.pi],
    id: EXECUTOR_IDS.pi,
    versionArguments: ["--version"],
  },
] as const satisfies readonly InstalledHarnessCatalogEntry[];

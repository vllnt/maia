import { EXECUTOR_IDS } from "@maiaos/protocol";

import type { AcpEntry } from "../../harness/acp-entry/index.js";

/**
 * Antigravity serves ACP over stdio with pinned official flags. Its read
 * mode is `plan`, in which it still asks to edit and run commands, so it
 * runs where the OS keeps the worktree unchanged alongside it (F1): macOS,
 * under the Seatbelt profile of `harness/acp/seatbelt.ts` (ACP-2). Linux
 * stays refused until Landlock does the same.
 */
export const ANTIGRAVITY_ACP_ENTRY: AcpEntry = Object.freeze({
  command: "agy",
  configOptions: Object.freeze({
    effortId: "thought_level",
    modeId: "mode",
    modelId: "model",
  }),
  darwinTeamId: "EQHXZ8M8AV",
  id: EXECUTOR_IDS.antigravity,
  label: "Antigravity",
  ownerKind: "antigravity-session",
  readMode: Object.freeze({
    enforcedPlatforms: Object.freeze<NodeJS.Platform[]>(["darwin"]),
    modeId: "plan",
  }),
  resume: true,
  serverArguments: Object.freeze([
    "acp",
    "--stdio",
    "--include-default-customizations=false",
  ]),
  signInStep:
    "run 'agy acp --login' in a terminal on the Node's machine and sign in",
});

import { ANTIGRAVITY_ACP_ENTRY } from "../../executors/antigravity/index.js";
import { GROK_CLI_ACP_ENTRY } from "../../executors/grok-cli/index.js";
import type { AcpEntry } from "../acp-entry/index.js";

/** The ACP CLIs this Node runs; each one is a registered executor. */
export const ACP_ENTRIES: readonly AcpEntry[] = Object.freeze([
  ANTIGRAVITY_ACP_ENTRY,
  GROK_CLI_ACP_ENTRY,
]);

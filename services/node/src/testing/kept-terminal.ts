import type { ManagedTerminalAdoption } from "../runtime/process/resource/contract/index.js";

/** The answers a helper gives for a Terminal that launched under a lease. */
export const keptTerminalAdoption: ManagedTerminalAdoption = {
  capabilityBitmap: 8n,
  nonce: new Uint8Array(16).fill(7),
  selectedTier: "local_user_interactive_terminal",
  targetTriple: "linux-x64",
  token: new Uint8Array(32).fill(9),
};

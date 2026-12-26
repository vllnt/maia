import type { ManagedTerminalAdoption } from "../../runtime/process/resource/contract/index.js";
import type { KeptTerminalRecord } from "../../terminal/kept/index.js";

/** The answers a helper gives for a Terminal that launched under a lease. */
export const keptTerminalAdoption: ManagedTerminalAdoption = {
  capabilityBitmap: 8n,
  nonce: new Uint8Array(16).fill(7),
  selectedTier: "local_user_interactive_terminal",
  targetTriple: "linux-x64",
  token: new Uint8Array(32).fill(9),
};

const limits = {
  maximumCpuTimeMilliseconds: 60_000,
  maximumMemoryBytes: 512 * 1024 * 1024,
  maximumProcessCount: 8,
  maximumWallTimeMilliseconds: 120_000,
};

const repositoryAuthority = {
  gitCommonDevice: "1",
  gitCommonDirectory: "/work/.git",
  gitCommonInode: "2",
  rootDevice: "1",
  rootInode: "3",
  rootPath: "/work",
};

const streamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: 256 * 1024,
};

/** The record of a Terminal that launched under a lease: its adoption answers and launch request. */
export const keptTerminalRecord = (terminalId: string): KeptTerminalRecord => ({
  adoption: keptTerminalAdoption,
  request: {
    arguments_: ["-l"],
    environment: { ["HOME"]: "/home/maia", ["TERM"]: "xterm-256color" },
    executable: "/bin/bash",
    interactiveTerminal: {
      columns: 80,
      generation: 1,
      nativeOperationSequence: 1,
      rows: 24,
      terminalId,
    },
    limits,
    owner: {
      commandId: "command_kept",
      kind: "interactive-terminal",
      terminalId,
      workspaceId: "workspace_kept",
    },
    repositoryAuthority,
    standardInput: "pipe",
    streamLimits,
    workingDirectory: "/work",
  },
});

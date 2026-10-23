import type { BootstrapClientDependencies } from "./client.js";
import type { StartBootstrapNode } from "./launcher.js";
import type { ConfirmOnTerminal } from "./terminal.js";

export type BootstrapCliDependencies = BootstrapClientDependencies & {
  readonly confirmOnTerminal: ConfirmOnTerminal;
  readonly startBootstrapNode: StartBootstrapNode;
};

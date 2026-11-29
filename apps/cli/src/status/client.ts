import type { MonitorBootstrapCreateResult } from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

export const makeStatusClient = (node: CliNodeOperations) => ({
  createMonitorBootstrap: (): CliNodeEffect<MonitorBootstrapCreateResult> =>
    node.runNodeClientOperation((client, options) =>
      client.createMonitorBootstrap(options),
    ),
  readStatus: () => node.readStatus,
});

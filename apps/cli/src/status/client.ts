import type {
  LocalNodeStatusResult,
  MonitorBootstrapCreateResult,
} from "@maiaos/sdk";

import type { CliNodeOperations, CliNodeResult } from "../local-node/client.js";

export const makeStatusClient = (node: CliNodeOperations) => ({
  createMonitorBootstrap: (): Promise<
    CliNodeResult<MonitorBootstrapCreateResult>
  > =>
    node.runNodeClientOperation((client, options) =>
      client.createMonitorBootstrap(options),
    ),
  readStatus: (): Promise<LocalNodeStatusResult> => node.readStatus(),
});

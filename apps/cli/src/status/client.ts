import type {
  LocalNodeStatusResult,
  MonitorBootstrapCreateResult,
} from "@maiaos/sdk";

import {
  type CliNodeOperations,
  type CliNodeResult,
  makeCliNodeOperations,
} from "../local-node/client.js";

export const makeStatusClient = (node: CliNodeOperations) => ({
  createMonitorBootstrap: (): Promise<
    CliNodeResult<MonitorBootstrapCreateResult>
  > =>
    node.runNodeClientOperation((client, options) =>
      client.createMonitorBootstrap(options),
    ),
  readStatus: (): Promise<LocalNodeStatusResult> => node.readStatus(),
});

const defaultStatusClient = makeStatusClient(makeCliNodeOperations());
export const createMonitorBootstrap =
  defaultStatusClient.createMonitorBootstrap;
export const readLocalNodeStatus = defaultStatusClient.readStatus;

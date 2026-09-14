import type { ProviderPoolListResult } from "@maiaos/sdk";
import { providerPoolListParametersSchema } from "@maiaos/sdk";

import {
  type CliNodeOperations,
  type CliNodeResult,
  makeCliNodeOperations,
} from "../local-node/client.js";

export const makeProviderClient = (node: CliNodeOperations) => ({
  listProviderPools: (): Promise<CliNodeResult<ProviderPoolListResult>> =>
    node.runValidatedNodeOperation(
      {},
      providerPoolListParametersSchema,
      (client, parameters, options) =>
        client.listProviderPools(parameters, options),
    ),
});

export const { listProviderPools } = makeProviderClient(
  makeCliNodeOperations(),
);

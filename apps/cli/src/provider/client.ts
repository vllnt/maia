import type { ProviderPoolListResult } from "@maiaos/sdk";
import { providerPoolListParametersSchema } from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

export const makeProviderClient = (node: CliNodeOperations) => ({
  listProviderPools: (): CliNodeEffect<ProviderPoolListResult> =>
    node.runValidatedNodeOperation(
      {},
      providerPoolListParametersSchema,
      (client, parameters, options) =>
        client.listProviderPools(parameters, options),
    ),
});

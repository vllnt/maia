import type { ProviderPoolListResult } from "@maiaos/sdk";
import { providerPoolListParametersSchema } from "@maiaos/sdk";

import {
  type CliNodeResult,
  runValidatedNodeOperation,
} from "../local-node/client.js";

export const listProviderPools = (): Promise<
  CliNodeResult<ProviderPoolListResult>
> =>
  runValidatedNodeOperation(
    {},
    providerPoolListParametersSchema,
    (client, parameters, options) =>
      client.listProviderPools(parameters, options),
  );

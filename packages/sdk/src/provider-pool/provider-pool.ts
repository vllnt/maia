import type {
  ProviderPoolListParameters,
  ProviderPoolListResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type ProviderPoolClient = {
  readonly listProviderPools: (
    parameters: ProviderPoolListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProviderPoolListResult>;
};

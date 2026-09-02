import {
  type ProviderPoolListParameters,
  type ProviderPoolListResult,
  providerPoolListResultSchema,
} from "@maiaos/protocol";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "./request-options.js";

export type ProviderPoolClient = {
  readonly listProviderPools: (
    parameters: ProviderPoolListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProviderPoolListResult>;
};

export const makeProviderPoolClient = (
  request: LocalNodeRequester,
): ProviderPoolClient => ({
  listProviderPools: (parameters, options) =>
    request(
      { method: "provider.pool.list", parameters },
      providerPoolListResultSchema,
      options,
    ),
});

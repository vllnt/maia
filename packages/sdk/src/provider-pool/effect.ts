import { providerPoolListResultSchema } from "@maiaos/protocol";

import type {
  EffectClient,
  LocalNodeEffectRequester,
} from "../request/effect.js";

import type { ProviderPoolClient } from "./provider-pool.js";

export const makeProviderPoolOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ProviderPoolClient, TError> => ({
  listProviderPools: (parameters, options) =>
    request(
      { method: "provider.pool.list", parameters },
      providerPoolListResultSchema,
      options,
    ),
});

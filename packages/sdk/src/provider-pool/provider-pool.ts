import type {
  ProviderPoolListParameters,
  ProviderPoolListResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeProviderPoolOperations } from "./effect.js";

export type ProviderPoolClient = {
  readonly listProviderPools: (
    parameters: ProviderPoolListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProviderPoolListResult>;
};

export const makeProviderPoolClient = (
  request: LocalNodeRequester,
): ProviderPoolClient =>
  toPromiseClient<ProviderPoolClient>(
    makeProviderPoolOperations(fromPromiseRequester(request)),
  );

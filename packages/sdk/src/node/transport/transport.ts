import * as Effect from "effect/Effect";

import {
  createLocalNodeClient,
  type LocalNodeClient,
} from "../../client/index.js";
import type { MaiaTransport } from "../../request/index.js";
import {
  makeNodeApiHttpRequest,
  type NodeApiTransportOptions,
  toClientError,
} from "../http/index.js";

/** The Promise facade of the Effect HTTP transport; an aborted signal interrupts the request. */
export const createNodeApiTransport = (
  options: NodeApiTransportOptions,
): MaiaTransport => {
  const request = makeNodeApiHttpRequest(options);
  return {
    request: (envelope, requestOptions) => {
      const signal = requestOptions?.signal;
      return Effect.runPromise(
        request(envelope, requestOptions),
        signal === undefined ? undefined : { signal },
      ).catch((error: unknown) => {
        throw toClientError(error, signal);
      });
    },
  };
};

export const createNodeApiClient = (
  options: NodeApiTransportOptions,
): LocalNodeClient => createLocalNodeClient(createNodeApiTransport(options));

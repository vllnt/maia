import type { InvocationContextShowResult } from "@maiaos/sdk";
import {
  INVOCATION_CONTEXT_ERROR_NODE_UNAVAILABLE,
  invocationContextShowParametersSchema,
} from "@maiaos/sdk";
import { showAttachedCurrentContext as showAttachedSdkContext } from "@maiaos/sdk/node";

import {
  type CliNodeResult,
  resolveCliDiscoveryOptions,
  runNodeOperation,
  runValidatedNodeOperation,
} from "../local-node/client.js";

const mapUnavailableContext = <TValue>(
  result: CliNodeResult<TValue>,
): CliNodeResult<TValue> =>
  !result.ok && result.error.code === "node_unavailable"
    ? {
        error: {
          code: INVOCATION_CONTEXT_ERROR_NODE_UNAVAILABLE,
          message: "The authenticated Maia node is unavailable.",
          retryable: true,
        },
        ok: false,
      }
    : result;

export const showAttachedCurrentContext = (): Promise<
  CliNodeResult<InvocationContextShowResult>
> =>
  runNodeOperation((signal) =>
    showAttachedSdkContext({
      ...resolveCliDiscoveryOptions(),
      signal,
    }),
  ).then(mapUnavailableContext);

export const showCurrentContext = (): Promise<
  CliNodeResult<InvocationContextShowResult>
> =>
  runValidatedNodeOperation(
    {},
    invocationContextShowParametersSchema,
    (client, parameters, options) =>
      client.showCurrentContext(parameters, options),
  ).then(mapUnavailableContext);

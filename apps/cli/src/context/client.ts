import type { InvocationContextShowResult } from "@maiaos/sdk";
import {
  INVOCATION_CONTEXT_ERROR_NODE_UNAVAILABLE,
  invocationContextShowParametersSchema,
} from "@maiaos/sdk";

import {
  type CliNodeOperations,
  type CliNodeResult,
  makeCliNodeOperations,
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

export const makeContextClient = (node: CliNodeOperations) => ({
  showAttachedCurrentContext: (): Promise<
    CliNodeResult<InvocationContextShowResult>
  > =>
    node
      .runDiscoveryOperation(async (options) => {
        const { showAttachedCurrentContext } = await import("@maiaos/sdk/node");
        return showAttachedCurrentContext(options);
      })
      .then(mapUnavailableContext),
  showCurrentContext: (): Promise<CliNodeResult<InvocationContextShowResult>> =>
    node
      .runValidatedNodeOperation(
        {},
        invocationContextShowParametersSchema,
        (client, parameters, options) =>
          client.showCurrentContext(parameters, options),
      )
      .then(mapUnavailableContext),
});

export const { showAttachedCurrentContext, showCurrentContext } =
  makeContextClient(makeCliNodeOperations());

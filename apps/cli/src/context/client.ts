import type { InvocationContextShowResult } from "@maiaos/sdk";
import {
  INVOCATION_CONTEXT_ERROR_NODE_UNAVAILABLE,
  invocationContextShowParametersSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type {
  CliNodeEffect,
  CliNodeOperations,
  CliNodeResult,
} from "../local-node/index.js";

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
  showAttachedCurrentContext: (): CliNodeEffect<InvocationContextShowResult> =>
    node
      .runDiscoveryOperation((options) =>
        Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
          Effect.flatMap((sdk) =>
            sdk.showAttachedCurrentContextEffect(options),
          ),
        ),
      )
      .pipe(Effect.map(mapUnavailableContext)),
  showCurrentContext: (): CliNodeEffect<InvocationContextShowResult> =>
    node
      .runValidatedNodeOperation(
        {},
        invocationContextShowParametersSchema,
        (client, parameters, options) =>
          client.showCurrentContext(parameters, options),
      )
      .pipe(Effect.map(mapUnavailableContext)),
});

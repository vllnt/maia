import {
  connectionCapacitySetParametersSchema,
  connectionCreateParametersSchema,
  connectionListParametersSchema,
  connectionModelsListParametersSchema,
  connectionShowParametersSchema,
  connectionStateSetParametersSchema,
  connectionUsageShowParametersSchema,
} from "@maiaos/sdk";

import type { CommandContext } from "../command-line/index.js";

import {
  readConnectionCapacity,
  readConnectionCreate,
  readConnectionList,
  readConnectionModels,
  readConnectionState,
  readConnectionTarget,
  readConnectionUsage,
} from "./input.js";
import { invoke, leaf } from "./node-call/index.js";

const usage = (tokens: readonly string[], context: CommandContext) =>
  invoke(
    {
      input: () => {
        const parsed = readConnectionUsage(tokens);
        return {
          connectionId: parsed.connection,
          ...(parsed.refresh ? { refresh: true } : {}),
        };
      },
      operation: context.dependencies.showConnectionUsage,
      parameters: connectionUsageShowParametersSchema,
    },
    context,
  );

/** `maia connection create`. */
export const runConnectionCreate = leaf((tokens, context) =>
  invoke(
    {
      input: () => readConnectionCreate(tokens),
      operation: context.dependencies.createConnection,
      parameters: connectionCreateParametersSchema,
    },
    context,
  ),
);

/** `maia connection list`. */
export const runConnectionList = leaf((tokens, context) =>
  invoke(
    {
      input: () => readConnectionList(tokens),
      operation: context.dependencies.listConnections,
      parameters: connectionListParametersSchema,
    },
    context,
  ),
);

/** `maia connection show <connection>`. */
export const runConnectionShow = leaf((tokens, context) =>
  invoke(
    {
      input: () => readConnectionTarget(tokens),
      operation: context.dependencies.showConnection,
      parameters: connectionShowParametersSchema,
    },
    context,
  ),
);

/** `maia connection models list --connection <connection>`. */
export const runConnectionModelsList = leaf((tokens, context) =>
  invoke(
    {
      input: () => readConnectionModels(tokens),
      operation: context.dependencies.listConnectionModels,
      parameters: connectionModelsListParametersSchema,
    },
    context,
  ),
);

/** `maia connection usage show <connection>`. */
export const runConnectionUsageShow = leaf(usage);

/** `maia connection capacity set <connection> --max-sessions <1..64>`. */
export const runConnectionCapacitySet = leaf((tokens, context) =>
  invoke(
    {
      input: () => readConnectionCapacity(tokens),
      operation: context.dependencies.setConnectionCapacity,
      parameters: connectionCapacitySetParametersSchema,
    },
    context,
  ),
);

const stateLeaf = (state: "disabled" | "enabled") =>
  leaf((tokens, context) =>
    invoke(
      {
        input: () => readConnectionState(tokens, state),
        operation: context.dependencies.setConnectionState,
        parameters: connectionStateSetParametersSchema,
      },
      context,
    ),
  );

/** `maia connection enable <connection>`. */
export const runConnectionEnable = stateLeaf("enabled");
/** `maia connection disable <connection>`. */
export const runConnectionDisable = stateLeaf("disabled");

import {
  type SecretSetConfirmParameters,
  secretSetConfirmParametersSchema,
  type SecretSetPreviewParameters,
  secretSetPreviewParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/**
 * A secret a person sets: the Node previews the name, then a confirmation
 * carries the value to the Node's secret store. The confirmation carries its
 * command id, so an unknown outcome names what to reconcile. A Session asks
 * for a secret by name through its own credential, never through this client.
 */
export const makeSecretClient = (node: CliNodeOperations) => ({
  confirmSecretSet: (input: SecretSetConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      secretSetConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmSecretSet(parameters, options),
      { commandId: input.commandId },
    ),
  previewSecretSet: (input: SecretSetPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      secretSetPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewSecretSet(parameters, options),
    ),
});

export type SecretCliDependencies = ReturnType<typeof makeSecretClient>;

import {
  type PrincipalConfirmParameters,
  principalConfirmParametersSchema,
  type PrincipalConfirmResult,
  type PrincipalPreviewParameters,
  principalPreviewParametersSchema,
  type PrincipalPreviewResult,
  type PrincipalShowResult,
} from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

/**
 * Bot principals of the Node: a person shows them and previews, then confirms
 * a new bot or a revocation. The confirmation carries its command ID, so an
 * unknown outcome names what to reconcile.
 */
export const makePrincipalClient = (node: CliNodeOperations) => ({
  confirmPrincipal: (
    input: PrincipalConfirmParameters,
  ): CliNodeEffect<PrincipalConfirmResult> =>
    node.runValidatedNodeOperation(
      input,
      principalConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmPrincipal(parameters, options),
      { commandId: input.commandId },
    ),
  previewPrincipal: (
    input: PrincipalPreviewParameters,
  ): CliNodeEffect<PrincipalPreviewResult> =>
    node.runValidatedNodeOperation(
      input,
      principalPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewPrincipal(parameters, options),
    ),
  showPrincipals: (): CliNodeEffect<PrincipalShowResult> =>
    node.runNodeClientOperation((client, options) =>
      client.showPrincipals(options),
    ),
});

export type PrincipalCliDependencies = ReturnType<typeof makePrincipalClient>;

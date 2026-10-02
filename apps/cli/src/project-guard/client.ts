import {
  type ProjectGuardSetParameters,
  projectGuardSetParametersSchema,
  type ProjectGuardShowParameters,
  projectGuardShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/** A Project's Session guards: a read, and a replacement for people with a receipt. */
export const makeProjectGuardClient = (node: CliNodeOperations) => ({
  setProjectGuard: (input: ProjectGuardSetParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectGuardSetParametersSchema,
      (client, parameters, options) =>
        client.setProjectGuard(parameters, options),
      { commandId: input.commandId },
    ),
  showProjectGuard: (input: ProjectGuardShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectGuardShowParametersSchema,
      (client, parameters, options) =>
        client.showProjectGuard(parameters, options),
    ),
});

export type ProjectGuardCliDependencies = ReturnType<
  typeof makeProjectGuardClient
>;

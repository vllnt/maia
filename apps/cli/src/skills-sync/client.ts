import {
  type SkillsSyncConfirmParameters,
  skillsSyncConfirmParametersSchema,
  type SkillsSyncConfirmResult,
  type SkillsSyncPreviewParameters,
  skillsSyncPreviewParametersSchema,
  type SkillsSyncPreviewResult,
  type SkillsSyncShowParameters,
  skillsSyncShowParametersSchema,
  type SkillsSyncShowResult,
} from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

/**
 * One Node's skills sync, through the public SDK. The SDK owns the fan-out
 * across Nodes; the command that binds a Node names it.
 */
export const makeSkillsSyncClient = (node: CliNodeOperations) => ({
  confirmSkillsSync: (
    input: SkillsSyncConfirmParameters,
  ): CliNodeEffect<SkillsSyncConfirmResult> =>
    node.runValidatedNodeOperation(
      input,
      skillsSyncConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmSkillsSync(parameters, options),
    ),
  previewSkillsSync: (
    input: SkillsSyncPreviewParameters,
  ): CliNodeEffect<SkillsSyncPreviewResult> =>
    node.runValidatedNodeOperation(
      input,
      skillsSyncPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewSkillsSync(parameters, options),
    ),
  showSkillsSync: (
    input: SkillsSyncShowParameters,
  ): CliNodeEffect<SkillsSyncShowResult> =>
    node.runValidatedNodeOperation(
      input,
      skillsSyncShowParametersSchema,
      (client, parameters, options) =>
        client.showSkillsSync(parameters, options),
    ),
});

export type SkillsSyncCliDependencies = ReturnType<typeof makeSkillsSyncClient>;

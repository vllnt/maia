import {
  type AgentPermissionConfirmParameters,
  agentPermissionConfirmParametersSchema,
  type AgentPermissionPreviewParameters,
  agentPermissionPreviewParametersSchema,
  type AgentPermissionPreviewResult,
} from "@maiaos/sdk";

import {
  type CommandContext,
  type CommandEffect,
  runInputTwoPhase,
} from "../command-line/index.js";
import type { CliNodeOperations } from "../local-node/index.js";

import { writeSessionResult } from "./output/index.js";

export const makeAgentPermissionCliClient = (node: CliNodeOperations) => ({
  confirmAgentPermission: (input: AgentPermissionConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      agentPermissionConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmAgentPermission(parameters, options),
      { commandId: input.commandId },
    ),
  previewAgentPermission: (input: AgentPermissionPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      agentPermissionPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewAgentPermission(parameters, options),
    ),
});

/**
 * `maia session agent-permission set`: the Node previews the grant from
 * `--input-stdin`, then a person confirms, or `--confirm-stdin` confirms a
 * piped preview.
 */
export const runAgentPermissionSet = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runInputTwoPhase({
    confirm: context.dependencies.confirmAgentPermission,
    confirmSchema: agentPermissionConfirmParametersSchema,
    context,
    describe: describePreview,
    label: "Agent permission input",
    preview: context.dependencies.previewAgentPermission,
    previewSchema: agentPermissionPreviewParametersSchema,
    question: "Grant this permission?",
    tokens,
    write: (result) =>
      writeSessionResult(result, context, (value) =>
        value.method === "session.agent-permission.preview"
          ? { command: value.method, result: value }
          : { command: value.method, result: value },
      ),
  });

const describePreview = (preview: AgentPermissionPreviewResult): string =>
  `Session ${preview.sessionId} in Workspace ${preview.workspaceId} may call: ${preview.operationIds.join(", ")}\nDefinition: ${preview.definitionRef.key}@${preview.definitionRef.version}\n`;

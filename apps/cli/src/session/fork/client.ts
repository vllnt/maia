import type {
  SessionForkConfirmParameters,
  SessionForkConfirmResult,
  SessionForkPreviewParameters,
  SessionForkPreviewResult,
  SessionSwitchConfirmParameters,
  SessionSwitchConfirmResult,
  SessionSwitchPreviewParameters,
  SessionSwitchPreviewResult,
} from "@maiaos/sdk";

import type {
  CliNodeEffect,
  CliNodeOperations,
} from "../../local-node/index.js";

/** The fork and switch operations `session fork` and `session switch` take from the CLI's context. */
export type SessionBranching = {
  readonly confirmSessionFork: (
    parameters: SessionForkConfirmParameters,
  ) => CliNodeEffect<SessionForkConfirmResult>;
  readonly confirmSessionSwitch: (
    parameters: SessionSwitchConfirmParameters,
  ) => CliNodeEffect<SessionSwitchConfirmResult>;
  readonly previewSessionFork: (
    parameters: SessionForkPreviewParameters,
  ) => CliNodeEffect<SessionForkPreviewResult>;
  readonly previewSessionSwitch: (
    parameters: SessionSwitchPreviewParameters,
  ) => CliNodeEffect<SessionSwitchPreviewResult>;
};

/**
 * Fork and switch through this command's Node: the SDK binds each preview to
 * its request and verifies each confirmation's receipt, and an unknown
 * outcome names the command ID to reconcile.
 */
export const makeSessionBranchingClient = (
  node: CliNodeOperations,
): SessionBranching => ({
  confirmSessionFork: (parameters) =>
    node.runNodeClientOperation(
      (client, options) => client.confirmSessionFork(parameters, options),
      { commandId: parameters.commandId },
    ),
  confirmSessionSwitch: (parameters) =>
    node.runNodeClientOperation(
      (client, options) => client.confirmSessionSwitch(parameters, options),
      { commandId: parameters.commandId },
    ),
  previewSessionFork: (parameters) =>
    node.runNodeClientOperation(
      (client, options) => client.previewSessionFork(parameters, options),
      { commandId: parameters.commandId },
    ),
  previewSessionSwitch: (parameters) =>
    node.runNodeClientOperation(
      (client, options) => client.previewSessionSwitch(parameters, options),
      { commandId: parameters.commandId },
    ),
});

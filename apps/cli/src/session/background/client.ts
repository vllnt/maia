import type {
  SessionBackgroundCancelConfirmParameters,
  SessionBackgroundCancelConfirmResult,
  SessionBackgroundCancelPreviewParameters,
  SessionBackgroundCancelPreviewResult,
  SessionBackgroundListParameters,
  SessionBackgroundListResult,
} from "@maiaos/sdk";

import type {
  CliNodeEffect,
  CliNodeOperations,
} from "../../local-node/index.js";

/** The background-job operations `session background` takes from the CLI's context. */
export type SessionBackground = {
  readonly confirmSessionBackgroundCancel: (
    parameters: SessionBackgroundCancelConfirmParameters,
  ) => CliNodeEffect<SessionBackgroundCancelConfirmResult>;
  readonly listSessionBackgroundJobs: (
    parameters: SessionBackgroundListParameters,
  ) => CliNodeEffect<SessionBackgroundListResult>;
  readonly previewSessionBackgroundCancel: (
    parameters: SessionBackgroundCancelPreviewParameters,
  ) => CliNodeEffect<SessionBackgroundCancelPreviewResult>;
};

/**
 * A Session's background jobs through this command's Node: the SDK binds the
 * list and the preview to their request and verifies the stop's receipt, and
 * an unknown outcome names the command ID to reconcile.
 */
export const makeSessionBackgroundClient = (
  node: CliNodeOperations,
): SessionBackground => ({
  confirmSessionBackgroundCancel: (parameters) =>
    node.runNodeClientOperation(
      (client, options) =>
        client.confirmSessionBackgroundCancel(parameters, options),
      { commandId: parameters.commandId },
    ),
  listSessionBackgroundJobs: (parameters) =>
    node.runNodeClientOperation((client, options) =>
      client.listSessionBackgroundJobs(parameters, options),
    ),
  previewSessionBackgroundCancel: (parameters) =>
    node.runNodeClientOperation(
      (client, options) =>
        client.previewSessionBackgroundCancel(parameters, options),
      { commandId: parameters.commandId },
    ),
});

import {
  type DiscoverySessionsListParameters,
  discoverySessionsListParametersSchema,
  type DiscoverySessionsListResult,
  importT3ConfirmParametersSchema,
  type ImportT3ConfirmResult,
  importT3PreviewParametersSchema,
  type ImportT3PreviewResult,
  sessionAdoptConfirmParametersSchema,
  type SessionAdoptConfirmResult,
  type SessionAdoptPreviewParameters,
  sessionAdoptPreviewParametersSchema,
  type SessionAdoptPreviewResult,
  type SessionHistoryReadParameters,
  sessionHistoryReadParametersSchema,
  type SessionHistoryReadResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
} from "../local-node/index.js";

type AdoptInput = Omit<SessionAdoptPreviewParameters, "commandId"> & {
  readonly commandId?: string;
};

const makePreviewClient = (node: CliNodeOperations) => ({
  previewSessionAdopt: (
    input: AdoptInput,
  ): CliNodeEffect<SessionAdoptPreviewResult> =>
    Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
      node.runValidatedNodeOperation(
        { ...input, commandId },
        sessionAdoptPreviewParametersSchema,
        (client, parameters, options) =>
          client.previewSessionAdopt(parameters, options),
      ),
    ),
  previewT3Import: (input: {
    readonly commandId?: string;
    readonly projectIds?: readonly string[];
  }): CliNodeEffect<ImportT3PreviewResult> =>
    Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
      node.runValidatedNodeOperation(
        { ...input, commandId },
        importT3PreviewParametersSchema,
        (client, parameters, options) =>
          client.previewT3Import(parameters, options),
      ),
    ),
});

const makeConfirmClient = (node: CliNodeOperations) => ({
  confirmSessionAdopt: (
    previewId: string,
  ): CliNodeEffect<SessionAdoptConfirmResult> =>
    node.runValidatedNodeOperation(
      { previewId },
      sessionAdoptConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmSessionAdopt(parameters, options),
    ),
  confirmT3Import: (previewId: string): CliNodeEffect<ImportT3ConfirmResult> =>
    node.runValidatedNodeOperation(
      { previewId },
      importT3ConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmT3Import(parameters, options),
    ),
});

/** Session discovery, history, adoption and T3 import through the public SDK. */
export const makeDiscoveryClient = (node: CliNodeOperations) => ({
  ...makePreviewClient(node),
  ...makeConfirmClient(node),
  listDiscoveredSessions: (
    input: DiscoverySessionsListParameters,
  ): CliNodeEffect<DiscoverySessionsListResult> =>
    node.runValidatedNodeOperation(
      input,
      discoverySessionsListParametersSchema,
      (client, parameters, options) =>
        client.listDiscoveredSessions(parameters, options),
    ),
  readSessionHistory: (
    input: SessionHistoryReadParameters,
  ): CliNodeEffect<SessionHistoryReadResult> =>
    node.runValidatedNodeOperation(
      input,
      sessionHistoryReadParametersSchema,
      (client, parameters, options) =>
        client.readSessionHistory(parameters, options),
    ),
});

export type DiscoveryCliDependencies = ReturnType<typeof makeDiscoveryClient>;

import {
  type DiscoverySessionsListParameters,
  discoverySessionsListParametersSchema,
  type DiscoverySessionsListResult,
  type SessionAdoptConfirmParameters,
  sessionAdoptConfirmParametersSchema,
  type SessionAdoptConfirmResult,
  type SessionAdoptPreviewOutcome,
  type SessionAdoptPreviewParameters,
  sessionAdoptPreviewParametersSchema,
  type SessionHistoryReadParameters,
  sessionHistoryReadParametersSchema,
  type SessionHistoryReadResult,
  type SessionHistorySearchParameters,
  sessionHistorySearchParametersSchema,
  type SessionHistorySearchResult,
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
  ): CliNodeEffect<SessionAdoptPreviewOutcome> =>
    Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
      node.runValidatedNodeOperation(
        { ...input, commandId },
        sessionAdoptPreviewParametersSchema,
        (client, parameters, options) =>
          client.previewSessionAdopt(parameters, options),
      ),
    ),
});

const makeConfirmClient = (node: CliNodeOperations) => ({
  confirmSessionAdopt: (
    input: SessionAdoptConfirmParameters,
  ): CliNodeEffect<SessionAdoptConfirmResult> =>
    node.runValidatedNodeOperation(
      input,
      sessionAdoptConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmSessionAdopt(parameters, options),
    ),
});

const makeHistoryClient = (node: CliNodeOperations) => ({
  readSessionHistory: (
    input: SessionHistoryReadParameters,
  ): CliNodeEffect<SessionHistoryReadResult> =>
    node.runValidatedNodeOperation(
      input,
      sessionHistoryReadParametersSchema,
      (client, parameters, options) =>
        client.readSessionHistory(parameters, options),
    ),
  searchSessionHistory: (
    input: SessionHistorySearchParameters,
  ): CliNodeEffect<SessionHistorySearchResult> =>
    node.runValidatedNodeOperation(
      input,
      sessionHistorySearchParametersSchema,
      (client, parameters, options) =>
        client.searchSessionHistory(parameters, options),
    ),
});

/** Session discovery, history and adoption through the public SDK. */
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
  ...makeHistoryClient(node),
});

export type DiscoveryCliDependencies = ReturnType<typeof makeDiscoveryClient>;

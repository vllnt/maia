import {
  type DiscoverySessionsListParameters,
  type DiscoverySessionsListResult,
  discoverySessionsListResultSchema,
  type ImportT3ConfirmParameters,
  type ImportT3ConfirmResult,
  importT3ConfirmResultSchema,
  type ImportT3PreviewParameters,
  type ImportT3PreviewResult,
  importT3PreviewResultSchema,
  type SessionAdoptConfirmParameters,
  type SessionAdoptConfirmResult,
  sessionAdoptConfirmResultSchema,
  type SessionAdoptPreviewParameters,
  type SessionAdoptPreviewResult,
  sessionAdoptPreviewResultSchema,
  type SessionHistoryReadParameters,
  type SessionHistoryReadResult,
  sessionHistoryReadResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import {
  type LocalNodeRequestOptions,
  MaiaClientError,
} from "../request/index.js";

import type { DiscoveryClient } from "./discovery.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The discovery response did not match the request.",
    );
};

/** The page holds at most `limit` sessions, each from a requested source. */
const parseList = (
  value: unknown,
  parameters: DiscoverySessionsListParameters,
): DiscoverySessionsListResult => {
  const result = discoverySessionsListResultSchema.parse(value);
  requireMatch(
    result.items.length <= parameters.limit &&
      result.includesContentFields ===
        (parameters.includeContentFields === true) &&
      result.items.every((item) =>
        item.sources.every((source) => parameters.sources.includes(source)),
      ),
  );
  return result;
};

const parseHistory = (
  value: unknown,
  parameters: SessionHistoryReadParameters,
): SessionHistoryReadResult => {
  const result = sessionHistoryReadResultSchema.parse(value);
  const target = parameters.target;
  requireMatch(
    result.messages.length <= parameters.limit &&
      result.offset === (parameters.offset ?? 0) &&
      (target.kind === "session" ||
        (result.executor === target.executor &&
          result.nativeId === target.nativeId)),
  );
  return result;
};

const parseAdoptPreview = (
  value: unknown,
  parameters: SessionAdoptPreviewParameters,
): SessionAdoptPreviewResult => {
  const result = sessionAdoptPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      result.executor === parameters.executor &&
      result.nativeId === parameters.nativeId &&
      result.workspaceId === parameters.workspaceId &&
      result.attestEnded === (parameters.attestEnded === true) &&
      (parameters.workingDirectory === undefined ||
        result.workingDirectory === parameters.workingDirectory),
  );
  return result;
};

const parseImportPreview = (
  value: unknown,
  parameters: ImportT3PreviewParameters,
): ImportT3PreviewResult => {
  const result = importT3PreviewResultSchema.parse(value);
  const wanted = parameters.projectIds;
  requireMatch(
    result.commandId === parameters.commandId &&
      (wanted === undefined ||
        result.projects.every((project) =>
          wanted.includes(project.t3ProjectId),
        )),
  );
  return result;
};

const confirmAdoption =
  <TError>(request: LocalNodeEffectRequester<TError>) =>
  (
    parameters: SessionAdoptConfirmParameters,
    options: LocalNodeRequestOptions,
  ) =>
    verifiedMutation(
      request(
        { method: "session.adopt.confirm", parameters },
        {
          parse: (value): SessionAdoptConfirmResult =>
            sessionAdoptConfirmResultSchema.parse(value),
        },
        options,
      ),
      options,
    );

const confirmImport =
  <TError>(request: LocalNodeEffectRequester<TError>) =>
  (parameters: ImportT3ConfirmParameters, options: LocalNodeRequestOptions) =>
    verifiedMutation(
      request(
        { method: "import.t3.confirm", parameters },
        {
          parse: (value): ImportT3ConfirmResult =>
            importT3ConfirmResultSchema.parse(value),
        },
        options,
      ),
      options,
    );

/**
 * Discovery and history are metadata and bounded reads; adoption and T3
 * import are previews a person confirms by preview ID.
 */
export const makeDiscoveryOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<DiscoveryClient, MaiaClientError | TError> => ({
  confirmSessionAdopt: confirmAdoption(request),
  confirmT3Import: confirmImport(request),
  listDiscoveredSessions: (parameters, options) =>
    request(
      { method: "discovery.sessions.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  previewSessionAdopt: (parameters, options) =>
    request(
      { method: "session.adopt.preview", parameters },
      { parse: (value) => parseAdoptPreview(value, parameters) },
      options,
    ),
  previewT3Import: (parameters, options) =>
    request(
      { method: "import.t3.preview", parameters },
      { parse: (value) => parseImportPreview(value, parameters) },
      options,
    ),
  readSessionHistory: (parameters, options) =>
    request(
      { method: "session.history.read", parameters },
      { parse: (value) => parseHistory(value, parameters) },
      options,
    ),
});

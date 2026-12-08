import {
  type DiscoverySessionsListParameters,
  type DiscoverySessionsListResult,
  discoverySessionsListResultSchema,
  sessionAdoptAlreadyAdoptedSchema,
  type SessionAdoptConfirmParameters,
  type SessionAdoptConfirmResult,
  sessionAdoptConfirmResultSchema,
  type SessionAdoptPreviewOutcome,
  type SessionAdoptPreviewParameters,
  type SessionAdoptPreviewResult,
  sessionAdoptPreviewResultSchema,
  type SessionHistoryReadParameters,
  type SessionHistoryReadResult,
  sessionHistoryReadResultSchema,
  type SessionHistorySearchParameters,
  sessionHistorySearchResultSchema,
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

const matchesFilters = (
  item: DiscoverySessionsListResult["items"][number],
  { adopted, observed }: DiscoverySessionsListParameters,
): boolean =>
  (adopted === undefined ||
    (item.adoptedSessionId !== undefined) === (adopted === "only")) &&
  (observed === undefined || item.observed === observed);

/**
 * The page holds at most `limit` sessions, each from a requested source and
 * each matching the filters; a truncated store was one of the requested.
 */
const parseList = (
  value: unknown,
  parameters: DiscoverySessionsListParameters,
): DiscoverySessionsListResult => {
  const result = discoverySessionsListResultSchema.parse(value);
  requireMatch(
    result.items.length <= parameters.limit &&
      result.includesContentFields ===
        (parameters.includeContentFields === true) &&
      result.items.every(
        (item) =>
          item.sources.every((source) => parameters.sources.includes(source)) &&
          matchesFilters(item, parameters),
      ) &&
      (result.truncatedSources ?? []).every((source) =>
        parameters.sources.includes(source),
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

const parseHistorySearch = (
  value: unknown,
  parameters: SessionHistorySearchParameters,
) => {
  const result = sessionHistorySearchResultSchema.parse(value);
  requireMatch(
    result.sessionId === parameters.sessionId &&
      result.offset === (parameters.offset ?? 0) &&
      result.matches.length ===
        Math.min(parameters.limit, Math.max(0, result.total - result.offset)),
  );
  return result;
};

/** Labels match as sets of pairs, whatever order either side lists them. */
const sameLabels = (
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean =>
  JSON.stringify(Object.entries(left ?? {}).toSorted()) ===
  JSON.stringify(Object.entries(right ?? {}).toSorted());

/**
 * A request that names no title accepts the default title the Node resolved,
 * and one that names no Workspace the one the Node resolved. A claim another
 * driver writes answers a request that asked to attach, and no other.
 */
const answersRequest = (
  result: SessionAdoptPreviewResult,
  parameters: SessionAdoptPreviewParameters,
): boolean =>
  result.commandId === parameters.commandId &&
  result.executor === parameters.executor &&
  result.nativeId === parameters.nativeId &&
  (parameters.workspaceId === undefined ||
    result.workspaceId === parameters.workspaceId) &&
  (result.writer !== "external" || parameters.attach === true) &&
  result.attestEnded === (parameters.attestEnded === true) &&
  result.role === parameters.role &&
  (parameters.title === undefined || result.title === parameters.title) &&
  sameLabels(result.labels, parameters.labels);

const parseAdoptPreview = (
  value: unknown,
  parameters: SessionAdoptPreviewParameters,
): SessionAdoptPreviewOutcome => {
  if (
    typeof value === "object" &&
    value !== null &&
    "alreadyAdopted" in value
  ) {
    const adopted = sessionAdoptAlreadyAdoptedSchema.parse(value);
    requireMatch(
      adopted.executor === parameters.executor &&
        adopted.nativeId === parameters.nativeId,
    );
    return adopted;
  }
  const result = sessionAdoptPreviewResultSchema.parse(value);
  requireMatch(answersRequest(result, parameters));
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

/**
 * Discovery and history are metadata and bounded reads; adoption is a
 * preview a person confirms by preview ID.
 */
export const makeDiscoveryOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<DiscoveryClient, MaiaClientError | TError> => ({
  confirmSessionAdopt: confirmAdoption(request),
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
  readSessionHistory: (parameters, options) =>
    request(
      { method: "session.history.read", parameters },
      { parse: (value) => parseHistory(value, parameters) },
      options,
    ),
  searchSessionHistory: (parameters, options) =>
    request(
      { method: "session.history.search", parameters },
      { parse: (value) => parseHistorySearch(value, parameters) },
      options,
    ),
});

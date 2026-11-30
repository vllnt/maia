import type {
  DiscoverySessionsListParameters,
  DiscoverySessionsListResult,
  SessionAdoptConfirmParameters,
  SessionAdoptConfirmResult,
  SessionAdoptPreviewOutcome,
  SessionAdoptPreviewParameters,
  SessionHistoryReadParameters,
  SessionHistoryReadResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeDiscoveryOperations } from "./effect.js";

export type DiscoveryClient = {
  readonly confirmSessionAdopt: (
    parameters: SessionAdoptConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionAdoptConfirmResult>;
  readonly listDiscoveredSessions: (
    parameters: DiscoverySessionsListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<DiscoverySessionsListResult>;
  readonly previewSessionAdopt: (
    parameters: SessionAdoptPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionAdoptPreviewOutcome>;
  readonly readSessionHistory: (
    parameters: SessionHistoryReadParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionHistoryReadResult>;
};

export const makeDiscoveryClient = (
  request: LocalNodeRequester,
): DiscoveryClient =>
  toPromiseClient<DiscoveryClient>(
    makeDiscoveryOperations(fromPromiseRequester(request)),
  );

export {
  ADOPTION_REFUSED_ERROR_CODE,
  ALREADY_ADOPTED_ERROR_CODE,
  type DiscoveredSession,
  type DiscoveryGroup,
  type DiscoverySessionsListParameters,
  discoverySessionsListParametersSchema,
  type DiscoverySessionsListResult,
  MAX_DISCOVERY_PAGE_SIZE,
  MAX_DISCOVERY_WINDOW_DAYS,
  SESSION_DETACHED_ERROR_CODE,
  SESSION_READ_ONLY_ERROR_CODE,
  type SessionAdoptAlreadyAdopted,
  type SessionAdoptConfirmParameters,
  sessionAdoptConfirmParametersSchema,
  type SessionAdoptConfirmResult,
  type SessionAdoptPreviewOutcome,
  type SessionAdoptPreviewParameters,
  sessionAdoptPreviewParametersSchema,
  type SessionAdoptPreviewResult,
  sessionDetachConfirmParametersSchema,
  type SessionHistoryMessage,
  type SessionHistoryReadParameters,
  sessionHistoryReadParametersSchema,
  type SessionHistoryReadResult,
  type SessionWriter,
} from "@maiaos/protocol";

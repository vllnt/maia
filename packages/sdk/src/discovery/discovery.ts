import type {
  DiscoverySessionsListParameters,
  DiscoverySessionsListResult,
  ImportT3ConfirmParameters,
  ImportT3ConfirmResult,
  ImportT3PreviewParameters,
  ImportT3PreviewResult,
  SessionAdoptConfirmParameters,
  SessionAdoptConfirmResult,
  SessionAdoptPreviewParameters,
  SessionAdoptPreviewResult,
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
  readonly confirmT3Import: (
    parameters: ImportT3ConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ImportT3ConfirmResult>;
  readonly listDiscoveredSessions: (
    parameters: DiscoverySessionsListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<DiscoverySessionsListResult>;
  readonly previewSessionAdopt: (
    parameters: SessionAdoptPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionAdoptPreviewResult>;
  readonly previewT3Import: (
    parameters: ImportT3PreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ImportT3PreviewResult>;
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
  type DiscoveredSession,
  type DiscoveryGroup,
  type DiscoverySessionsListParameters,
  discoverySessionsListParametersSchema,
  type DiscoverySessionsListResult,
  type ImportT3ConfirmParameters,
  importT3ConfirmParametersSchema,
  type ImportT3ConfirmResult,
  type ImportT3PreviewParameters,
  importT3PreviewParametersSchema,
  type ImportT3PreviewResult,
  type SessionAdoptConfirmParameters,
  sessionAdoptConfirmParametersSchema,
  type SessionAdoptConfirmResult,
  type SessionAdoptPreviewParameters,
  sessionAdoptPreviewParametersSchema,
  type SessionAdoptPreviewResult,
  type SessionHistoryMessage,
  type SessionHistoryReadParameters,
  sessionHistoryReadParametersSchema,
  type SessionHistoryReadResult,
  type T3ImportProject,
} from "@maiaos/protocol";

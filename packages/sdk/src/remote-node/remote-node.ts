import type {
  RemoteNodeInstallConfirmParameters,
  RemoteNodeInstallConfirmResult,
  RemoteNodeInstallPreviewParameters,
  RemoteNodeInstallPreviewResult,
  RemoteNodeListParameters,
  RemoteNodeListResult,
  RemoteNodeRemoveConfirmParameters,
  RemoteNodeRemoveConfirmResult,
  RemoteNodeRemovePreviewParameters,
  RemoteNodeRemovePreviewResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeRemoteNodeOperations } from "./effect.js";

/** The local Node's registry of remote Nodes it installed over SSH. */
export type RemoteNodeClient = {
  readonly confirmRemoteNodeInstall: (
    parameters: RemoteNodeInstallConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RemoteNodeInstallConfirmResult>;
  readonly confirmRemoteNodeRemove: (
    parameters: RemoteNodeRemoveConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RemoteNodeRemoveConfirmResult>;
  readonly listRemoteNodes: (
    parameters: RemoteNodeListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RemoteNodeListResult>;
  readonly previewRemoteNodeInstall: (
    parameters: RemoteNodeInstallPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RemoteNodeInstallPreviewResult>;
  readonly previewRemoteNodeRemove: (
    parameters: RemoteNodeRemovePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RemoteNodeRemovePreviewResult>;
};

export const makeRemoteNodeClient = (
  request: LocalNodeRequester,
): RemoteNodeClient =>
  toPromiseClient<RemoteNodeClient>(
    makeRemoteNodeOperations(fromPromiseRequester(request)),
  );

export {
  type RemoteNodeExecutor,
  type RemoteNodeInstallConfirmParameters,
  remoteNodeInstallConfirmParametersSchema,
  type RemoteNodeInstallConfirmResult,
  type RemoteNodeInstallPlan,
  type RemoteNodeInstallPreviewParameters,
  remoteNodeInstallPreviewParametersSchema,
  type RemoteNodeInstallPreviewResult,
  type RemoteNodeListParameters,
  remoteNodeListParametersSchema,
  type RemoteNodeListResult,
  type RemoteNodeRecord,
  type RemoteNodeRemoveConfirmParameters,
  remoteNodeRemoveConfirmParametersSchema,
  type RemoteNodeRemoveConfirmResult,
  type RemoteNodeRemovePreviewParameters,
  remoteNodeRemovePreviewParametersSchema,
  type RemoteNodeRemovePreviewResult,
} from "@maiaos/protocol";

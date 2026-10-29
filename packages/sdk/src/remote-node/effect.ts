import {
  type RemoteNodeInstallConfirmParameters,
  remoteNodeInstallConfirmResultSchema,
  type RemoteNodeInstallPreviewParameters,
  remoteNodeInstallPreviewResultSchema,
  remoteNodeListResultSchema,
  type RemoteNodeRecord,
  type RemoteNodeRegisterConfirmParameters,
  remoteNodeRegisterConfirmResultSchema,
  type RemoteNodeRegisterPreviewParameters,
  remoteNodeRegisterPreviewResultSchema,
  type RemoteNodeRemoveConfirmParameters,
  remoteNodeRemoveConfirmResultSchema,
  type RemoteNodeRemovePreviewParameters,
  remoteNodeRemovePreviewResultSchema,
} from "@maiaos/protocol";

import type {
  EffectClient,
  LocalNodeEffectRequester,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { RemoteNodeClient } from "./remote-node.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The remote Node response did not match the request.",
    );
};

const parsePreview = (
  value: unknown,
  parameters: RemoteNodeInstallPreviewParameters,
) => {
  const result = remoteNodeInstallPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      (result.state !== "ready" ||
        (result.name === parameters.name &&
          result.plan.profile === parameters.profile &&
          result.plan.keep === parameters.keep)),
  );
  return result;
};

const nodeMatches = (
  node: RemoteNodeRecord,
  parameters: { readonly name: string },
): boolean => node.name === parameters.name;

const parseInstallConfirmation = (
  value: unknown,
  parameters: RemoteNodeInstallConfirmParameters,
) => {
  const result = remoteNodeInstallConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      result.inputDigest === parameters.inputDigest &&
      nodeMatches(result.node, parameters) &&
      result.node.host === parameters.host &&
      result.node.profile === parameters.profile,
  );
  return result;
};

const parseRemovePreview = (
  value: unknown,
  parameters: RemoteNodeRemovePreviewParameters,
) => {
  const result = remoteNodeRemovePreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      result.name === parameters.name &&
      result.purge === parameters.purge &&
      result.expectedRevision === parameters.expectedRevision,
  );
  return result;
};

const parseRemoveConfirmation = (
  value: unknown,
  parameters: RemoteNodeRemoveConfirmParameters,
) => {
  const result = remoteNodeRemoveConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      result.inputDigest === parameters.inputDigest &&
      nodeMatches(result.node, parameters),
  );
  return result;
};

/** The Node a register names: its host, and its launcher when the caller named one. */
const registerMatches = (
  found: { readonly host: string; readonly launcherPath: string },
  parameters: RemoteNodeRegisterPreviewParameters,
): boolean =>
  found.host === parameters.host &&
  (parameters.launcherPath === undefined ||
    found.launcherPath === parameters.launcherPath);

const parseRegisterPreview = (
  value: unknown,
  parameters: RemoteNodeRegisterPreviewParameters,
) => {
  const result = remoteNodeRegisterPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      result.name === parameters.name &&
      registerMatches(result.plan, parameters) &&
      (parameters.profile === undefined ||
        result.plan.profile === parameters.profile),
  );
  return result;
};

const parseRegisterConfirmation = (
  value: unknown,
  parameters: RemoteNodeRegisterConfirmParameters,
) => {
  const result = remoteNodeRegisterConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      result.inputDigest === parameters.inputDigest &&
      nodeMatches(result.node, parameters) &&
      result.node.origin === "registered" &&
      registerMatches(result.node, parameters),
  );
  return result;
};

const makeRemoteNodeRegisterOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<RemoteNodeClient, TError>,
  "confirmRemoteNodeRegister" | "previewRemoteNodeRegister"
> => ({
  confirmRemoteNodeRegister: (parameters, options) =>
    request(
      { method: "node.remote.register.confirm", parameters },
      { parse: (value) => parseRegisterConfirmation(value, parameters) },
      options,
    ),
  previewRemoteNodeRegister: (parameters, options) =>
    request(
      { method: "node.remote.register.preview", parameters },
      { parse: (value) => parseRegisterPreview(value, parameters) },
      options,
    ),
});

const makeRemoteNodeReadOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<EffectClient<RemoteNodeClient, TError>, "listRemoteNodes"> => ({
  listRemoteNodes: (parameters, options) =>
    request(
      { method: "node.remote.list", parameters },
      remoteNodeListResultSchema,
      options,
    ),
});

const makeRemoteNodeInstallOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<RemoteNodeClient, TError>,
  "confirmRemoteNodeInstall" | "previewRemoteNodeInstall"
> => ({
  confirmRemoteNodeInstall: (parameters, options) =>
    request(
      { method: "node.remote.install.confirm", parameters },
      { parse: (value) => parseInstallConfirmation(value, parameters) },
      options,
    ),
  previewRemoteNodeInstall: (parameters, options) =>
    request(
      { method: "node.remote.install.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
});

const makeRemoteNodeRemoveOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<RemoteNodeClient, TError>,
  "confirmRemoteNodeRemove" | "previewRemoteNodeRemove"
> => ({
  confirmRemoteNodeRemove: (parameters, options) =>
    request(
      { method: "node.remote.remove.confirm", parameters },
      { parse: (value) => parseRemoveConfirmation(value, parameters) },
      options,
    ),
  previewRemoteNodeRemove: (parameters, options) =>
    request(
      { method: "node.remote.remove.preview", parameters },
      { parse: (value) => parseRemovePreview(value, parameters) },
      options,
    ),
});

/** The remote Node registry's operations; each checks its result against the request. */
export const makeRemoteNodeOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<RemoteNodeClient, TError> => ({
  ...makeRemoteNodeReadOperations(request),
  ...makeRemoteNodeInstallOperations(request),
  ...makeRemoteNodeRegisterOperations(request),
  ...makeRemoteNodeRemoveOperations(request),
});

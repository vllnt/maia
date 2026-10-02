import { createHash } from "node:crypto";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

export type RemoteNodeRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `node.remote.${string}` }
>;
export type RemoteNodeResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `node.remote.${string}` }
>;
export type InstallPreviewRequest = Extract<
  RemoteNodeRequest,
  { readonly method: "node.remote.install.preview" }
>;
export type InstallConfirmRequest = Extract<
  RemoteNodeRequest,
  { readonly method: "node.remote.install.confirm" }
>;
export type RemovePreviewRequest = Extract<
  RemoteNodeRequest,
  { readonly method: "node.remote.remove.preview" }
>;
export type RemoveConfirmRequest = Extract<
  RemoteNodeRequest,
  { readonly method: "node.remote.remove.confirm" }
>;

export const isRemoteNodeRequest = (
  request: LocalNodeRequestPayload,
): request is RemoteNodeRequest => request.method.startsWith("node.remote.");

export type InstallInput = InstallPreviewRequest["parameters"];

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const hashOf = sha256;

/** Every input that decides what an install does, in a fixed order. */
export const installTarget = (input: InstallInput) => [
  input.name,
  input.host,
  input.root,
  input.profile,
  input.keep,
  input.release,
  input.nodeRuntime,
  input.codexBin ?? "",
  input.claudeBin ?? "",
];

/** The probe and plan of one target: previews of the same input share it. */
export const previewKey = (input: InstallInput): string =>
  sha256(JSON.stringify(installTarget(input).slice(1)));

/**
 * The digest a confirmation binds: actor, command, every install input, the
 * plan digest and the registry revision the preview read.
 */
export const installInputDigest = (input: {
  readonly actorId: string;
  readonly expectedRevision: bigint;
  readonly parameters: InstallInput;
  readonly planDigest: string;
}): string =>
  `sha256:${sha256(
    JSON.stringify([
      "node.remote.install.confirm",
      input.actorId,
      input.parameters.commandId,
      installTarget(input.parameters),
      input.planDigest,
      input.expectedRevision.toString(),
    ]),
  )}`;

export const removeInputDigest = (input: {
  readonly actorId: string;
  readonly parameters: RemovePreviewRequest["parameters"];
}): string =>
  `sha256:${sha256(
    JSON.stringify([
      "node.remote.remove.confirm",
      input.actorId,
      input.parameters.commandId,
      input.parameters.name,
      input.parameters.expectedRevision,
      input.parameters.purge,
    ]),
  )}`;

/** A command id bound to its actor, method and exact input, the proof included. */
export const confirmCommandIdentity = (
  actorId: string,
  request: InstallConfirmRequest | RemoveConfirmRequest,
) => {
  const { proof, waitMs: _waitMs, ...input } = request.parameters;
  return {
    actorId,
    commandId: request.parameters.commandId,
    method: request.method,
    requestDigest: sha256(
      JSON.stringify([
        request.method,
        actorId,
        JSON.stringify(input, Object.keys(input).toSorted()),
        sha256(proof),
      ]),
    ),
  };
};

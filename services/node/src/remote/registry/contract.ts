import { createHash } from "node:crypto";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
  RemoteNodeRecord,
  RemoteNodeRegisterPlan,
} from "@maiaos/protocol";
import type { Effect, Exit, FileSystem, Layer, Option } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { RemoteCommand } from "../command/index.js";
import type { HostFacts, PlanOutcome } from "../host/index.js";
import type { RemoteInstallError } from "../install/index.js";

import type { GreetingTarget } from "./greeting.js";

export type RemoteNodeRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `node.remote.${string}` }
>;
export type RemoteNodeResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `node.remote.${string}` }
>;
export type RegisterPreviewRequest = Extract<
  RemoteNodeRequest,
  { readonly method: "node.remote.register.preview" }
>;
export type RegisterConfirmRequest = Extract<
  RemoteNodeRequest,
  { readonly method: "node.remote.register.confirm" }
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

export type RegisterInput = RegisterPreviewRequest["parameters"];

/** Covers every field of a register plan, the Node's instance included. */
export const registerPlanDigest = (plan: RemoteNodeRegisterPlan): string =>
  `sha256:${sha256(
    JSON.stringify([
      plan.host,
      plan.launcherPath,
      plan.profile,
      plan.instanceId,
      plan.maiaVersion,
    ]),
  )}`;

/**
 * The digest a register confirmation binds: actor, command, every input, the
 * greeting's plan digest and the registry revision the preview read.
 */
export const registerInputDigest = (input: {
  readonly actorId: string;
  readonly expectedRevision: bigint;
  readonly parameters: RegisterInput;
  readonly planDigest: string;
}): string =>
  `sha256:${sha256(
    JSON.stringify([
      "node.remote.register.confirm",
      input.actorId,
      input.parameters.commandId,
      [
        input.parameters.name,
        input.parameters.host,
        input.parameters.launcherPath ?? "",
        input.parameters.profile ?? "",
      ],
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
  request:
    InstallConfirmRequest | RegisterConfirmRequest | RemoveConfirmRequest,
) => {
  const { proof, ...input } = request.parameters;
  // A wait changes how long a request waits, never what it does.
  const keys = Object.keys(input).filter((key) => key !== "waitMs");
  return {
    actorId,
    commandId: request.parameters.commandId,
    method: request.method,
    requestDigest: sha256(
      JSON.stringify([
        request.method,
        actorId,
        JSON.stringify(input, keys.toSorted()),
        sha256(proof),
      ]),
    ),
  };
};

/** How the Node reaches a host: `ssh` in production, a local shell in tests. */
export type RemoteHostLayer = (
  host: string,
) => Layer.Layer<RemoteCommand, never, ChildProcessSpawner>;

export type RemotePlatform = ChildProcessSpawner | FileSystem.FileSystem;

export type PreviewOutcome = {
  readonly facts: HostFacts;
  readonly outcome: PlanOutcome;
};

/**
 * Long-running remote work the local Node owns: the probe behind a preview,
 * and the install or removal a confirmation starts. Each job runs in the
 * Node's scope, one per Node name, and records its end in the registry.
 */
export type RemoteNodeJobs = {
  readonly awaitJob: (name: string, waitMs: number) => Effect.Effect<void>;
  /** The greeting of a running Node, over the bridge `--node` opens. */
  readonly greet: (
    target: GreetingTarget,
  ) => Effect.Effect<RemoteNodeRegisterPlan, NodeRuntimeError>;
  readonly preview: (
    input: InstallInput,
    waitMs: number,
  ) => Effect.Effect<
    Option.Option<Exit.Exit<PreviewOutcome, RemoteInstallError>>,
    RemoteInstallError
  >;
  readonly startInstall: (input: {
    readonly commandId: string;
    readonly parameters: InstallInput;
    readonly planDigest: string;
  }) => Effect.Effect<void>;
  readonly startRemove: (input: {
    readonly commandId: string;
    readonly node: RemoteNodeRecord;
    readonly purge: boolean;
  }) => Effect.Effect<void>;
};

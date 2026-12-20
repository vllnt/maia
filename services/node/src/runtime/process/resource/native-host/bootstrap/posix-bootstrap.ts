import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import type {
  ProcessLaunchAuthorization,
  RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import {
  consumeInvocationAttachmentNativeLease,
  type DarwinVouchedTargetExpectation,
  type InvocationAttachmentNativeLease,
  managedPiVouchTarget,
  openDarwinVouchedTarget,
  skillsVouchTarget,
  soleManagedPiAuthorization,
  vendorLaunchAuthorization,
  vendorLaunchIntegrations,
} from "../../launch/index.js";
import {
  nativeHostPlatformForTarget,
  type NativeProcessHostArtifactLease,
  verifyArtifactBinding,
} from "../artifact/index.js";
import { joinHelperCgroup } from "../linux/index.js";

import type {
  NativeProcessHostBootstrap,
  NativeProcessHostTransport,
} from "./bootstrap.js";
import {
  type HelperLaunch,
  requireDarwinSeatbelt,
} from "./helper-environment.js";
import {
  type HelperKeep,
  helperTransport,
  killHelper,
  spawnHelper,
} from "./helper-process.js";

export type PosixNativeProcessHostOptions = {
  readonly targets: readonly DarwinVouchedTargetExpectation[];
};

/** macOS and Linux helpers share this bootstrap; the table names which apply. */
const requirePosixHost = (
  artifact: NativeProcessHostArtifactLease,
): Effect.Effect<void, NodeRuntimeError> =>
  nativeHostPlatformForTarget(artifact.targetTriple, {
    architecture: process.arch,
    platform: process.platform,
  })?.posixHelper === true
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          `The ${artifact.targetTriple} native process host is unavailable.`,
        ),
      );

/** The vouch target of the one vendor authorization this launch carries. */
const vendorLaunchTarget = (
  authorization?: ProcessLaunchAuthorization,
): DarwinVouchedTargetExpectation | undefined => {
  const integration = vendorLaunchIntegrations.find(
    (candidate) =>
      vendorLaunchAuthorization(authorization, candidate)?.vouchTarget
        .adapter === candidate,
  );
  return integration === undefined
    ? undefined
    : vendorLaunchAuthorization(authorization, integration)?.vouchTarget;
};

const piRpcLaunchTarget = (
  authorization?: ProcessLaunchAuthorization,
): DarwinVouchedTargetExpectation | undefined => {
  const piRpc = authorization?.piRpc;
  if (piRpc === undefined) return;
  return {
    adapter: "pi-rpc",
    adapterVersion: piRpc.policy.adapterVersion,
    conversationPolicyRevision: piRpc.policy.conversationPolicyRevision,
    executablePath: piRpc.artifact.interpreterPath,
    ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
    sandboxPolicyRevision: piRpc.policy.conversationPolicyRevision,
    sha256: piRpc.artifact.interpreterSha256,
    vouchPolicyRevision: piRpc.policy.vouchPolicyRevision,
  };
};

const skillsLaunchTarget = (
  authorization?: ProcessLaunchAuthorization,
): DarwinVouchedTargetExpectation | undefined =>
  authorization?.skills === undefined
    ? undefined
    : skillsVouchTarget(authorization.skills.artifact);

/** A managed Pi launch's target, when managed Pi is its sole authority. */
const managedPiLaunchTarget = (
  authorization?: ProcessLaunchAuthorization,
): DarwinVouchedTargetExpectation | undefined => {
  const managedPi = soleManagedPiAuthorization(authorization);
  return managedPi === undefined
    ? undefined
    : managedPiVouchTarget(managedPi.artifact);
};

/** The targets a launch may open: its authorization's one, or the host's own. */
export const resolvedTargets = (
  authorization: ProcessLaunchAuthorization | undefined,
  options: PosixNativeProcessHostOptions,
): readonly DarwinVouchedTargetExpectation[] => {
  const target =
    vendorLaunchTarget(authorization) ??
    piRpcLaunchTarget(authorization) ??
    skillsLaunchTarget(authorization) ??
    managedPiLaunchTarget(authorization);
  return target === undefined ? options.targets : Object.freeze([target]);
};

type VouchedHelperInput = {
  readonly artifact: NativeProcessHostArtifactLease;
  readonly authorization?: ProcessLaunchAuthorization;
  readonly options: PosixNativeProcessHostOptions;
  /** The cgroup the helper joins before the Node sends it a frame. */
  readonly placement?: string;
  readonly request: RegisteredProcessResourceLaunchRequest;
};

const consumeAttachmentLease = (
  input: VouchedHelperInput,
): Effect.Effect<
  InvocationAttachmentNativeLease | undefined,
  NodeRuntimeError
> =>
  input.authorization?.invocationAttachment === undefined
    ? Effect.succeed(void 0)
    : consumeInvocationAttachmentNativeLease(
        input.authorization.invocationAttachment,
        input.request.owner,
      );

/** What the helper's environment takes from a vouched launch. */
const helperLaunch = (input: VouchedHelperInput): HelperLaunch => ({
  ...(input.authorization === undefined
    ? {}
    : { authorization: input.authorization }),
  ...(input.request.darwinSeatbelt === undefined
    ? {}
    : { darwinSeatbelt: input.request.darwinSeatbelt }),
  ...(input.request.filesystem === undefined
    ? {}
    : { filesystem: input.request.filesystem }),
  owner: input.request.owner,
  ...(input.request.readDenials === undefined
    ? {}
    : { readDenials: input.request.readDenials }),
});

const spawnVouchedHelper = (input: VouchedHelperInput) =>
  Effect.scoped(
    Effect.gen(function* () {
      const attachment = yield* consumeAttachmentLease(input);
      const target = yield* openDarwinVouchedTarget(
        input.request,
        resolvedTargets(input.authorization, input.options),
      );
      const spawn = spawnHelper({
        artifact: input.artifact,
        ...(attachment === undefined
          ? {}
          : { attachmentDescriptor: attachment.descriptor }),
        detached: input.request.owner.kind === "interactive-terminal",
        launch: { ...helperLaunch(input), target: target.adapter },
        targetDescriptor: target.descriptor,
      });
      return yield* attachment === undefined
        ? spawn
        : spawn.pipe(Effect.ensuring(Effect.ignore(attachment.close)));
    }),
  );

const openHelper = Effect.fnUntraced(function* (
  input: VouchedHelperInput,
): Effect.fn.Return<NativeProcessHostTransport, NodeRuntimeError, Scope.Scope> {
  yield* requirePosixHost(input.artifact);
  yield* requireDarwinSeatbelt(input.artifact, input.request);
  const keep: HelperKeep = { kept: false };
  const child = yield* Effect.acquireRelease(
    spawnVouchedHelper(input),
    (helper) =>
      Effect.sync(() => {
        helper.stdin.destroy();
        helper.stdout.destroy();
        if (keep.kept) helper.unref();
        else killHelper(helper);
      }),
  );
  yield* verifyArtifactBinding(input.artifact);
  if (input.placement !== undefined) {
    yield* joinHelperCgroup(child.pid, input.placement).pipe(
      Effect.provide(NodeFileSystem.layer),
    );
  }
  return helperTransport(child, input, keep);
});

export const makePosixNativeProcessHostBootstrap = (
  options: PosixNativeProcessHostOptions,
): NativeProcessHostBootstrap => ({
  open: (artifact, request, launch) =>
    openHelper({
      artifact,
      authorization: launch?.authorization,
      options,
      placement: launch?.placement,
      request,
    }),
});

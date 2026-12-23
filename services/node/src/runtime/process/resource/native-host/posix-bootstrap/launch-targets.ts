import type { ProcessLaunchAuthorization } from "../../contract/index.js";
import {
  type DarwinVouchedTargetExpectation,
  managedPiVouchTarget,
  skillsVouchTarget,
  soleManagedPiAuthorization,
  vendorLaunchAuthorization,
  vendorLaunchIntegrations,
} from "../../launch/index.js";

import type { PosixNativeProcessHostOptions } from "./inputs.js";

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

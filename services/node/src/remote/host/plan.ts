import type { HostFacts } from "./assessment/index.js";
import { assessHost } from "./assessment/index.js";
import {
  buildPlan,
  diskBlockers,
  identify,
  type InstallRequest,
  type PlanOutcome,
  type ReleaseArtifacts,
  releaseCountBlockers,
  requestBlockers,
  uploadSize,
} from "./plan/index.js";
export {
  AGENT_DIRECTORY,
  BUNDLE_FILE,
  CHECKSUM_FILE,
  CLI_FILE,
  CLI_LAUNCHER,
  CURRENT_LINK,
  DEFAULT_INSTALL_PROFILE,
  DEFAULT_INSTALL_ROOT,
  DEFAULT_KEEP_RELEASES,
  HELPER_FILE,
  LAUNCH_FILE,
  MAIN_FILE,
  MAX_KEEP_RELEASES,
  MIN_KEEP_RELEASES,
  PANEL_DIRECTORY,
  PLAN_SCHEMA,
  releaseBinFor,
  RUNTIME_FILE,
  runtimeBinFor,
} from "./plan/index.js";
export {
  type AgentPackage,
  type ArtifactFile,
  type FileTree,
  type InstallLock,
  type InstallPlan,
  type InstallRequest,
  type PackageFile,
  type PlannedFile,
  type PlanOutcome,
  type ReleaseArtifacts,
  type RunningRelease,
  type ServiceDefinition,
} from "./plan/index.js";
export {
  checksumLines,
  packageDigest,
  releaseIdFor,
  releaseVersionOf,
  runtimeIdFor,
} from "./plan/index.js";
export {
  serviceDefinition,
  type ServiceLocation,
  serviceLocation,
} from "./plan/index.js";
export { pruneBetween } from "./plan/index.js";
export {
  activeService,
  planRollback,
  type RollbackOutcome,
} from "./plan/index.js";

/**
 * A deterministic plan: the same facts, request and artifacts always yield
 * the same plan. A host that cannot hold hard containment gets every blocker
 * at once, and Maia uploads or changes nothing for it.
 */
export const planInstall = (input: {
  readonly artifacts: ReleaseArtifacts;
  readonly facts: HostFacts;
  readonly request: InstallRequest;
}): PlanOutcome => {
  const identity = identify(input.facts, input.artifacts);
  const plan = buildPlan({ ...input, identity });
  const blockers = [
    ...requestBlockers(input.request, input.artifacts),
    ...assessHost(input.facts, input.request.profile),
    ...diskBlockers(input.facts, uploadSize(identity, input.artifacts)),
    ...releaseCountBlockers(plan),
  ];
  return blockers.length > 0
    ? { _tag: "Blocked", blockers }
    : { _tag: "Ready", plan };
};

import {
  currentManifest,
  type HostFacts,
  type InstalledRelease,
  type InstallManifest,
  planExecutors,
} from "../assessment/index.js";

import { PLAN_CHECKS, planMode } from "./checks.js";
import {
  BUNDLE_FILE,
  CLI_FILE,
  CLI_LAUNCHER,
  HELPER_FILE,
  MAIN_FILE,
  PLAN_SCHEMA,
  RUNTIME_FILE,
  runtimeBinFor,
} from "./layout.js";
import { lockFor, manifestsFor, pruneBetween } from "./manifests.js";
import type {
  ArtifactFile,
  InstallPlan,
  InstallRequest,
  PlannedFile,
  ReleaseArtifacts,
  RunningRelease,
  ServiceDefinition,
} from "./model.js";
import type { Identity } from "./release-id.js";
import { activeOf, serviceDefinition } from "./service.js";

const plannedFiles = (artifacts: ReleaseArtifacts): readonly PlannedFile[] => [
  {
    bytes: artifacts.bundle.bytes,
    mode: "0600",
    name: BUNDLE_FILE,
    sha256: artifacts.bundle.sha256,
    source: artifacts.bundle.path,
  },
  {
    bytes: artifacts.main.bytes,
    mode: "0600",
    name: MAIN_FILE,
    sha256: artifacts.main.sha256,
    source: artifacts.main.path,
  },
  {
    bytes: artifacts.helper.bytes,
    mode: "0700",
    name: HELPER_FILE,
    sha256: artifacts.helper.sha256,
    source: artifacts.helper.path,
  },
  {
    bytes: artifacts.cli.bytes,
    mode: "0600",
    name: CLI_FILE,
    sha256: artifacts.cli.sha256,
    source: artifacts.cli.path,
  },
];

export const uploadSize = (
  identity: Identity,
  artifacts: ReleaseArtifacts,
): number =>
  (identity.uploadRelease
    ? plannedFiles(artifacts).reduce(
        (sum, file) => sum + file.bytes,
        artifacts.agent.bytes + (artifacts.panel?.bytes ?? 0),
      )
    : 0) + (identity.uploadRuntime ? artifacts.runtime.bytes : 0);

const runtimePlan = (
  facts: HostFacts,
  identity: Identity,
  runtime: ArtifactFile,
): InstallPlan["runtime"] => ({
  directory: `${facts.root}/runtime/${identity.runtimeId}`,
  file: {
    bytes: runtime.bytes,
    mode: "0700",
    name: RUNTIME_FILE,
    sha256: runtime.sha256,
    source: runtime.path,
  },
  id: identity.runtimeId,
  upload: identity.uploadRuntime,
});

const releasePlan = (
  facts: HostFacts,
  identity: Identity,
  artifacts: ReleaseArtifacts,
): InstallPlan["release"] => ({
  agent: artifacts.agent,
  cli: {
    path: `${facts.root}/versions/${identity.releaseId}/${CLI_LAUNCHER}`,
    sha256: artifacts.cli.sha256,
  },
  directory: `${facts.root}/versions/${identity.releaseId}`,
  files: plannedFiles(artifacts),
  id: identity.releaseId,
  maiaVersion: artifacts.maiaVersion,
  ...(artifacts.panel === undefined ? {} : { panel: artifacts.panel }),
  upload: identity.uploadRelease,
});

const serviceFor = (input: {
  readonly facts: HostFacts;
  readonly identity: Identity;
  readonly pathDirectories: readonly string[];
  readonly profile: string;
}): ServiceDefinition =>
  serviceDefinition({
    home: input.facts.home,
    pathDirectories: input.pathDirectories,
    profile: input.profile,
    releaseId: input.identity.releaseId,
    root: input.facts.root,
    runtimeId: input.identity.runtimeId,
  });

/** The active release with the service that names it. */
const runningOf = (
  active: InstalledRelease,
  input: {
    readonly facts: HostFacts;
    readonly pathDirectories: readonly string[];
    readonly profile: string;
  },
): RunningRelease => ({
  id: active.id,
  service: serviceDefinition({
    home: input.facts.home,
    pathDirectories: input.pathDirectories,
    profile: input.profile,
    releaseId: active.id,
    root: input.facts.root,
    runtimeId: active.runtime,
  }),
});

type PlanInput = {
  readonly artifacts: ReleaseArtifacts;
  readonly facts: HostFacts;
  readonly identity: Identity;
  readonly request: InstallRequest;
};

/** What the plan installs: the release, its runtime, the pinned executors and the unit. */
const installedParts = (input: PlanInput, current?: InstallManifest) => {
  const { artifacts, facts, identity, request } = input;
  const executors = planExecutors(facts.executors, {
    bin: runtimeBinFor(facts.root, identity.runtimeId),
    sha256: artifacts.runtime.sha256,
  });
  const active = activeOf(current);
  const running =
    active === undefined ||
    active.id === identity.releaseId ||
    facts.current !== undefined
      ? undefined
      : runningOf(active, {
          facts,
          pathDirectories: executors.pathDirectories,
          profile: request.profile,
        });
  return {
    executors: executors.executors,
    release: releasePlan(facts, identity, artifacts),
    runtime: runtimePlan(facts, identity, artifacts.runtime),
    ...(running === undefined ? {} : { running }),
    service: serviceFor({
      facts,
      identity,
      pathDirectories: executors.pathDirectories,
      profile: request.profile,
    }),
  };
};

export const buildPlan = (input: PlanInput): InstallPlan => {
  const { artifacts, facts, identity, request } = input;
  const current = currentManifest(facts);
  const { active, manifest, staged } = manifestsFor({
    ...input,
    ...(current === undefined ? {} : { current }),
  });
  return {
    ...installedParts(input, current),
    activeManifest: active,
    checks: PLAN_CHECKS,
    host: request.host,
    lock: lockFor(facts, current, request.profile),
    manifest,
    mode: planMode(current, identity.releaseId),
    profile: request.profile,
    prune: pruneBetween(current, manifest),
    root: facts.root,
    schema: PLAN_SCHEMA,
    stagedManifest: staged,
    uploadBytes: uploadSize(identity, artifacts),
  };
};

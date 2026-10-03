import { createHash } from "node:crypto";

import type {
  RemoteNodeBlocker,
  RemoteNodeExecutor,
  RemoteNodeHostFacts,
  RemoteNodeInstallPlan,
  RemoteNodeRecord,
} from "@maiaos/protocol";

import {
  type Blocker,
  currentManifest,
  type HostFacts,
  type InstallPlan,
} from "../host/index.js";

const text = (value: string, maximum: number): string =>
  value.length > maximum ? `${value.slice(0, maximum - 1)}…` : value;

/** Covers every detail of a plan: artifacts, unit, PATH, pins and the manifest the lock compares. */
export const planDigest = (plan: InstallPlan): string =>
  `sha256:${createHash("sha256").update(JSON.stringify(plan)).digest("hex")}`;

export const factsSummary = (facts: HostFacts): RemoteNodeHostFacts => {
  const active = currentManifest(facts)?.active;
  return {
    ...(active === undefined ? {} : { activeRelease: active }),
    arch: text(facts.arch, 64),
    distro: text(facts.distro, 256),
    home: text(facts.home, 512),
    kernel: text(facts.kernel, 128),
    ...(facts.landlockAbi === undefined
      ? {}
      : { landlockAbi: facts.landlockAbi }),
    linger: text(facts.linger, 64),
    os: text(facts.os, 64),
    root: text(facts.root, 512),
    rootState: facts.rootState,
    ...(facts.systemdVersion === undefined
      ? {}
      : { systemdVersion: facts.systemdVersion }),
    user: text(facts.user, 64),
  };
};

export const blockersSummary = (
  blockers: readonly Blocker[],
): readonly RemoteNodeBlocker[] =>
  blockers.slice(0, 32).map((blocker) => ({
    code: blocker.code,
    message: text(blocker.message, 1024),
    ...(blocker.remedy === undefined
      ? {}
      : { remedy: text(blocker.remedy, 1024) }),
  }));

const pinOf = (executor: RemoteNodeExecutor | undefined) =>
  executor?.path === undefined || executor.sha256 === undefined
    ? undefined
    : { path: executor.path, sha256: executor.sha256 };

/** Executors whose pinned path or digest differs from the last install this Node recorded. */
const executorChanges = (
  before: readonly RemoteNodeExecutor[],
  after: readonly RemoteNodeExecutor[],
): RemoteNodeInstallPlan["executorChanges"] =>
  after.flatMap((executor) => {
    const from = pinOf(
      before.find((previous) => previous.executor === executor.executor),
    );
    const to = pinOf(executor);
    return from?.path === to?.path && from?.sha256 === to?.sha256
      ? []
      : [
          {
            executor: executor.executor,
            ...(from === undefined ? {} : { from }),
            ...(to === undefined ? {} : { to }),
          },
        ];
  });

/** No change to report before this Node recorded an install. */
const changesSince = (
  recorded: RemoteNodeRecord | undefined,
  executors: readonly RemoteNodeExecutor[],
): RemoteNodeInstallPlan["executorChanges"] =>
  recorded === undefined ? [] : executorChanges(recorded.executors, executors);

const pathOf = (plan: InstallPlan): string =>
  plan.service.environment.find(([name]) => name === "PATH")?.[1] ?? "";

const executorsOf = (plan: InstallPlan): readonly RemoteNodeExecutor[] =>
  plan.executors.map((executor) => ({
    ...executor,
    ...(executor.reason === undefined
      ? {}
      : { reason: text(executor.reason, 512) }),
  }));

const previousOf = (plan: InstallPlan) =>
  plan.manifest.previous === undefined
    ? {}
    : { previousRelease: plan.manifest.previous };

/** What a person confirms: the plan's choices, without its local file paths. */
export const planSummary = (input: {
  readonly keep: number;
  readonly plan: InstallPlan;
  readonly recorded?: RemoteNodeRecord;
}): RemoteNodeInstallPlan => {
  const { keep, plan, recorded } = input;
  const { mode, profile, prune, release, root, runtime, service } = plan;
  const { uploadBytes } = plan;
  const executors = executorsOf(plan);
  return {
    cli: release.cli,
    executorChanges: changesSince(recorded, executors),
    executors,
    keep,
    launcherPath: service.launcherPath,
    maiaVersion: release.maiaVersion,
    mode,
    path: pathOf(plan),
    ...previousOf(plan),
    profile,
    prune,
    releaseId: release.id,
    root,
    runtimeId: runtime.id,
    unitName: service.unitName,
    uploadBytes,
  };
};

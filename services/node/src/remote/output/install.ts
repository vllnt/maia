import { Effect } from "effect";

import { LOCAL_HOST } from "../command/index.js";
import type { InstallPlan, ReleaseArtifacts } from "../host/index.js";
import {
  installRemoteNode,
  type InstallReport,
  readReleaseArtifacts,
  type ReadyReport,
  type ReleaseDefault,
  releaseManifestOf,
} from "../install/index.js";
import { factsSummary, planSummary } from "../registry/index.js";
import {
  contractAnswer,
  installForUpdate,
  type UpdateDrain,
} from "../update/index.js";

import {
  EXIT_OK,
  mebibytes,
  type RemoteTarget,
  type ReplyEffect,
  seconds,
} from "./reply.js";

const uploadedText = (plan: InstallPlan): string =>
  plan.uploadBytes === 0
    ? "nothing (release and runtime already installed)"
    : mebibytes(plan.uploadBytes);

const timingText = (timings: InstallReport["timings"]): string =>
  `probe ${seconds(timings.probeMs)}, upload ${seconds(timings.uploadMs)}, verify ${seconds(timings.verifyMs)}, activate ${seconds(timings.activateMs)}, ready ${seconds(timings.readyMs)}, total ${seconds(timings.totalMs)}`;

const installSummary = (host: string, report: InstallReport): string => {
  const { changed, plan, pruned, ready, restarted, timings } = report;
  return [
    `Maia Node ${plan.release.id} on ${host} (${plan.mode}), profile ${plan.profile}, unit ${plan.service.unitName}`,
    `  root:      ${plan.root}`,
    `  uploaded:  ${uploadedText(plan)}`,
    `  service:   ${changed ? "unit written" : "unit unchanged"}, ${restarted ? "restarted" : "not restarted"}`,
    `  ready:     pid ${String(ready.hello.status.pid)}, ${ready.hello.status.processResources.capability.mode}`,
    `  bridge:    ${host === LOCAL_HOST ? "" : `ssh ${host} `}${plan.service.launcherPath}`,
    `  pruned:    ${pruned.length === 0 ? "none" : pruned.join(", ")}`,
    `  time:      ${timingText(timings)}`,
    "",
  ].join("\n");
};

/** What the host's Node reported once ready: the process and its containment. */
export const readySummary = (ready: ReadyReport) => ({
  containment: ready.hello.status.processResources.capability.mode,
  pid: ready.hello.status.pid,
});

/** The install's outcome: summaries and counts, never the probed manifest or the host's reports. */
export const installResult = (
  host: string,
  keep: number,
  report: InstallReport,
) => ({
  changed: report.changed,
  command: "remote.install",
  facts: factsSummary(report.facts),
  host,
  plan: planSummary({ keep, plan: report.plan }),
  pruned: report.pruned,
  ready: readySummary(report.ready),
  restarted: report.restarted,
  timings: report.timings,
});

type InstallCommand = RemoteTarget & {
  readonly contract?: UpdateDrain;
  readonly keep: number;
  readonly release?: string;
  readonly runtime: string;
};

/**
 * In the install contract this release runs the install an updater hands
 * over (`installForUpdate`); by hand it installs as asked.
 */
const installFor = (command: InstallCommand, artifacts: ReleaseArtifacts) => {
  const input = {
    artifacts,
    request: {
      host: command.host,
      keepReleases: command.keep,
      profile: command.profile,
    },
    root: command.root,
  };
  return command.contract === undefined
    ? installRemoteNode(input).pipe(
        Effect.map((report) => ({ busySessions: 0, report })),
      )
    : installForUpdate(input, command.contract);
};

/** `remote install`: the release named, else the installed release of the version this program runs. */
export const installReply = (
  command: InstallCommand,
  fallback: ReleaseDefault,
): ReplyEffect =>
  releaseManifestOf(command.release, fallback).pipe(
    Effect.flatMap((releaseManifest) =>
      readReleaseArtifacts({ releaseManifest, runtime: command.runtime }),
    ),
    Effect.flatMap((artifacts) => installFor(command, artifacts)),
    Effect.map(({ busySessions, report }) => ({
      code: EXIT_OK,
      human: installSummary(command.host, report),
      result: {
        ...installResult(command.host, command.keep, report),
        ...(command.contract === undefined
          ? {}
          : contractAnswer(busySessions, report.ready.hello.status.instanceId)),
      },
    })),
  );

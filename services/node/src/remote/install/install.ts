import { Effect, type FileSystem, Option, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { RemoteCommand } from "../command/index.js";
import {
  type HostFacts,
  type InstallPlan,
  type InstallRequest,
  planInstall,
  type ReleaseArtifacts,
  renderActivateScript,
  renderCommitScript,
  renderPackageUploadScript,
  renderPruneScript,
  renderUploadScript,
  type RootSpec,
} from "../host/index.js";

import { RemoteInstallError } from "./error.js";
import {
  awaitNodeReady,
  keyValues,
  listedValues,
  probeHost,
  type ReadyReport,
  runStep,
  timed,
  uploadArchive,
  uploadFile,
  withInstallLock,
} from "./steps.js";

export type InstallTimings = {
  readonly activateMs: number;
  readonly probeMs: number;
  readonly readyMs: number;
  readonly totalMs: number;
  readonly uploadMs: number;
  readonly verifyMs: number;
};

export type InstallReport = {
  readonly changed: boolean;
  readonly facts: HostFacts;
  readonly plan: InstallPlan;
  readonly pruned: readonly string[];
  readonly ready: ReadyReport;
  readonly restarted: boolean;
  readonly timings: InstallTimings;
};

const versionOutputSchema = Schema.fromJsonString(
  Schema.Struct({
    ok: Schema.Literal(true),
    result: Schema.Struct({
      command: Schema.Literal("version"),
      name: Schema.Literal("maia-node"),
      version: Schema.String,
    }),
  }),
);
const decodeVersionOutput = Schema.decodeUnknownOption(versionOutputSchema);

type Upload = {
  readonly file: InstallPlan["runtime"]["file"];
  readonly id: string;
  readonly kind: "runtime" | "versions";
};

const pendingUploads = (plan: InstallPlan): readonly Upload[] => [
  ...(plan.release.upload
    ? plan.release.files.map((file): Upload => ({
        file,
        id: plan.release.id,
        kind: "versions",
      }))
    : []),
  ...(plan.runtime.upload
    ? [
        {
          file: plan.runtime.file,
          id: plan.runtime.id,
          kind: "runtime" as const,
        },
      ]
    : []),
];

/** Uploads what the host lacks; the host checks each file on arrival. */
export const uploadRelease = (plan: InstallPlan) =>
  Effect.forEach(
    pendingUploads(plan),
    (upload) =>
      uploadFile(
        `Upload ${upload.file.name}`,
        renderUploadScript({ ...upload, root: plan.root }),
        upload.file.source,
      ),
    { discard: true },
  ).pipe(
    Effect.andThen(
      plan.release.upload
        ? uploadArchive(
            "Upload @maiaos/agent",
            renderPackageUploadScript({
              agent: plan.release.agent,
              id: plan.release.id,
              root: plan.root,
            }),
            plan.release.agent,
          )
        : Effect.void,
    ),
  );

/** Moves the upload into place and proves the runtime runs this bundle. */
export const verifyRelease = (plan: InstallPlan) =>
  runStep("Verify", renderCommitScript(plan)).pipe(
    Effect.flatMap((result) => {
      const output = Option.getOrUndefined(
        decodeVersionOutput(keyValues(result.stdout).get("version")),
      );
      return output?.result.version === plan.release.maiaVersion
        ? Effect.void
        : Effect.fail(
            new RemoteInstallError({
              code: "step_failed",
              message: `The installed bundle reports ${output?.result.version ?? "no version"}, not ${plan.release.maiaVersion}.`,
            }),
          );
    }),
  );

/** Writes launcher, unit and manifest, then starts or restarts the unit when needed. */
export const activateRelease = (plan: InstallPlan) =>
  runStep(
    "Activate",
    renderActivateScript({
      description: `Maia Node ${plan.profile} ${plan.release.id}`,
      manifest: plan.manifest,
      root: plan.root,
      service: plan.service,
    }),
  ).pipe(
    Effect.map((result) => {
      const values = keyValues(result.stdout);
      return {
        changed: values.get("changed") === "1",
        restarted: values.get("restarted") === "1",
      };
    }),
  );

/** Removes the releases the plan drops and upload leftovers; returns what went. */
export const pruneReleases = (plan: InstallPlan) =>
  runStep("Prune", renderPruneScript(plan)).pipe(
    Effect.map((result) => listedValues(result.stdout, "removed")),
  );

const applyPlan = (plan: InstallPlan) =>
  withInstallLock(plan.root, () =>
    Effect.gen(function* () {
      const [, uploadMs] = yield* timed(uploadRelease(plan));
      const [, verifyMs] = yield* timed(verifyRelease(plan));
      const [activation, activateMs] = yield* timed(activateRelease(plan));
      const [ready, readyMs] = yield* timed(awaitNodeReady(plan.service));
      const pruned = yield* pruneReleases(plan);
      return {
        ...activation,
        pruned,
        ready,
        timings: { activateMs, readyMs, uploadMs, verifyMs },
      };
    }),
  );

const blocked = (
  host: string,
  facts: HostFacts,
  plan: ReturnType<typeof planInstall>,
) =>
  plan._tag === "Blocked"
    ? Effect.fail(
        new RemoteInstallError({
          blockers: plan.blockers,
          code: "blocked",
          facts,
          message: `${host} cannot run a contained Maia Node.`,
        }),
      )
    : Effect.succeed(plan.plan);

/**
 * Probe, plan, upload what is missing, verify, activate, wait for a ready
 * contained Node over the SSH bridge, then prune. A blocked plan fails with
 * every blocker before any write; a second run with the same artifacts
 * uploads nothing and restarts nothing.
 */
export const installRemoteNode = (input: {
  readonly artifacts: ReleaseArtifacts;
  readonly request: InstallRequest;
  readonly root: RootSpec;
}): Effect.Effect<
  InstallReport,
  RemoteInstallError,
  ChildProcessSpawner | FileSystem.FileSystem | RemoteCommand
> =>
  timed(
    Effect.gen(function* () {
      const [facts, probeMs] = yield* timed(
        probeHost({ profile: input.request.profile, root: input.root }),
      );
      const plan = yield* blocked(
        input.request.host,
        facts,
        planInstall({ ...input, facts }),
      );
      const applied = yield* applyPlan(plan);
      return { ...applied, facts, plan, probeMs };
    }),
  ).pipe(
    Effect.map(([{ probeMs, ...report }, totalMs]) => ({
      ...report,
      timings: { ...report.timings, probeMs, totalMs },
    })),
  );

import { Effect, type FileSystem, Option, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { RemoteCommand } from "../command/index.js";
import {
  type ExecutableOverrides,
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

const versionOutputSchema = (name: "maia" | "maia-node") =>
  Schema.fromJsonString(
    Schema.Struct({
      ok: Schema.Literal(true),
      result: Schema.Struct({
        command: Schema.Literal("version"),
        name: Schema.Literal(name),
        version: Schema.String,
      }),
    }),
  );
const decodeVersionOutput = {
  cli: Schema.decodeUnknownOption(versionOutputSchema("maia")),
  node: Schema.decodeUnknownOption(versionOutputSchema("maia-node")),
};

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
export const uploadRelease = (plan: InstallPlan, nonce: string) =>
  Effect.forEach(
    pendingUploads(plan),
    (upload) =>
      uploadFile(
        `Upload ${upload.file.name}`,
        renderUploadScript({ ...upload, nonce, root: plan.root }),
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
              nonce,
              root: plan.root,
            }),
            plan.release.agent,
          )
        : Effect.void,
    ),
  );

/** The version a `--json version` line reports, when it decodes. */
const reportedVersion = (
  decode: (typeof decodeVersionOutput)["cli"],
  line: string | undefined,
): string | undefined => Option.getOrUndefined(decode(line))?.result.version;

/**
 * Moves the upload into place, records it in the staged manifest, and
 * proves the runtime runs this bundle and its CLI at the release version.
 */
export const verifyRelease = (plan: InstallPlan, nonce: string) =>
  runStep("Verify", renderCommitScript({ nonce, plan, root: plan.root })).pipe(
    Effect.flatMap((result) => {
      const values = keyValues(result.stdout);
      const expected = plan.release.maiaVersion;
      const mismatch = [
        [
          "bundle",
          reportedVersion(decodeVersionOutput.node, values.get("version")),
        ],
        [
          "bin/maia",
          reportedVersion(decodeVersionOutput.cli, values.get("cli")),
        ],
      ].find(([, version]) => version !== expected);
      return mismatch === undefined
        ? Effect.void
        : Effect.fail(
            new RemoteInstallError({
              code: "step_failed",
              message: `The installed ${mismatch[0] ?? ""} does not report version ${expected}.`,
            }),
          );
    }),
  );

/**
 * Writes launcher, unit and the active manifest (which still lists what
 * pruning drops), then starts or restarts the unit when needed.
 */
export const activateRelease = (plan: InstallPlan, nonce: string) =>
  runStep(
    "Activate",
    renderActivateScript({
      description: `Maia Node ${plan.profile} ${plan.release.id}`,
      manifest: plan.activeManifest,
      nonce,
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
export const pruneReleases = (plan: InstallPlan, nonce: string) =>
  runStep("Prune", renderPruneScript({ nonce, plan, root: plan.root })).pipe(
    Effect.map((result) =>
      listedValues(
        result.stdout,
        "removed",
        new Set([
          ...plan.prune.releases.map((id) => `versions/${id}`),
          ...plan.prune.runtimes.map((id) => `runtime/${id}`),
        ]),
      ),
    ),
  );

/** How to recover from a release that runs but never became ready. */
const recoveryFor = (plan: InstallPlan): string => {
  const target = `${plan.host} --root ${plan.root} --profile ${plan.profile}`;
  return plan.manifest.previous === undefined
    ? `${plan.service.unitName} stays enabled on ${plan.release.id}; maia-node remote uninstall ${target} removes it.`
    : `${plan.service.unitName} stays enabled on ${plan.release.id}; maia-node remote rollback ${target} returns to ${plan.manifest.previous}.`;
};

const awaitActivated = (plan: InstallPlan) =>
  awaitNodeReady(plan.service, plan.release.maiaVersion).pipe(
    Effect.mapError(
      (error) =>
        new RemoteInstallError({
          code: error.code,
          ...(error.detail === undefined ? {} : { detail: error.detail }),
          message: error.message,
          remedy: recoveryFor(plan),
        }),
    ),
  );

const applyPlan = (plan: InstallPlan) =>
  withInstallLock({ ...plan.lock, root: plan.root }, (nonce) =>
    Effect.gen(function* () {
      const [, uploadMs] = yield* timed(uploadRelease(plan, nonce));
      const [, verifyMs] = yield* timed(verifyRelease(plan, nonce));
      const [activation, activateMs] = yield* timed(
        activateRelease(plan, nonce),
      );
      const [ready, readyMs] = yield* timed(awaitActivated(plan));
      const pruned = yield* pruneReleases(plan, nonce);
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
type InstallInput = {
  /** Refuses the fresh plan before any write, e.g. when it differs from a confirmed one. */
  readonly accept?: (
    plan: InstallPlan,
  ) => Effect.Effect<void, RemoteInstallError>;
  readonly artifacts: ReleaseArtifacts;
  readonly executables?: ExecutableOverrides;
  readonly request: InstallRequest;
  readonly root: RootSpec;
};

const probeFor = (input: InstallInput) =>
  probeHost({
    ...(input.executables === undefined
      ? {}
      : { executables: input.executables }),
    profile: input.request.profile,
    root: input.root,
  });

export const installRemoteNode = (
  input: InstallInput,
): Effect.Effect<
  InstallReport,
  RemoteInstallError,
  ChildProcessSpawner | FileSystem.FileSystem | RemoteCommand
> =>
  timed(
    Effect.gen(function* () {
      const [facts, probeMs] = yield* timed(probeFor(input));
      const plan = yield* blocked(
        input.request.host,
        facts,
        planInstall({ ...input, facts }),
      );
      if (input.accept !== undefined) yield* input.accept(plan);
      const applied = yield* applyPlan(plan);
      return { ...applied, facts, plan, probeMs };
    }),
  ).pipe(
    Effect.map(([{ probeMs, ...report }, totalMs]) => ({
      ...report,
      timings: { ...report.timings, probeMs, totalMs },
    })),
  );

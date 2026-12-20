import { Effect, type FileSystem, Option, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { RemoteCommand } from "../command/index.js";
import {
  AGENT_DIRECTORY,
  type ExecutableOverrides,
  type FileTree,
  type HostFacts,
  type InstallPlan,
  type InstallRequest,
  keyValues,
  PANEL_DIRECTORY,
  planInstall,
  type ReleaseArtifacts,
  renderActivateScript,
  renderCommitScript,
  renderPackageUploadScript,
  renderPruneScript,
  renderUploadScript,
  type RootSpec,
} from "../host/index.js";

import { NodeDrain } from "./drain.js";
import { RemoteInstallError } from "./error.js";
import { rollbackHeld } from "./lifecycle.js";
import { assertNotPaused, machinePauseFile } from "./pause.js";
import {
  asNotReady,
  liveSessions,
  recoverByRollback,
  type Releases,
  rollsBack,
} from "./recovery.js";
import {
  afterRestore,
  markRestorePoint,
  restoreBeforeRollback,
  restoreTargetOf,
} from "./restore.js";
import { logStep } from "./step-log.js";
import {
  listedValues,
  NodeHealth,
  probeHost,
  type ReadyReport,
  runStep,
  timed,
  unitIsActive,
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

/** Uploads a folder of the release as one archive into `directory`; the host checks each file. */
const uploadTree = (
  plan: InstallPlan,
  nonce: string,
  upload: {
    readonly directory: typeof AGENT_DIRECTORY | typeof PANEL_DIRECTORY;
    readonly step: string;
    readonly tree: FileTree;
  },
) =>
  uploadArchive(
    upload.step,
    renderPackageUploadScript({
      directory: upload.directory,
      id: plan.release.id,
      nonce,
      root: plan.root,
      tree: upload.tree,
    }),
    upload.tree,
  );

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
        ? uploadTree(plan, nonce, {
            directory: AGENT_DIRECTORY,
            step: "Upload @maiaos/agent",
            tree: plan.release.agent,
          })
        : Effect.void,
    ),
    Effect.andThen(
      plan.release.upload && plan.release.panel !== undefined
        ? uploadTree(plan, nonce, {
            directory: PANEL_DIRECTORY,
            step: "Upload the local panel",
            tree: plan.release.panel,
          })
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
      description: `Maia Node ${plan.profile}`,
      firstInstall: plan.mode === "install",
      manifest: plan.activeManifest,
      nonce,
      root: plan.root,
      ...(plan.running === undefined ? {} : { running: plan.running }),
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
  Effect.service(NodeHealth).pipe(
    Effect.flatMap((health) =>
      health.awaitReady(plan.service, plan.release.maiaVersion),
    ),
    Effect.mapError((error) =>
      error.code === "reboot_unsafe"
        ? error
        : new RemoteInstallError({
            code: error.code,
            ...(error.detail === undefined ? {} : { detail: error.detail }),
            message: error.message,
            remedy: recoveryFor(plan),
          }),
    ),
  );

/**
 * The Sessions alive before the swap. A Node that does not answer (down, or a
 * first install) leaves nothing to compare.
 */
const sessionsBefore = (plan: InstallPlan) =>
  plan.mode === "upgrade"
    ? unitIsActive(plan.service.unitName).pipe(
        Effect.flatMap((active) =>
          active
            ? Effect.service(NodeHealth).pipe(
                Effect.flatMap((health) =>
                  health.listSessions(plan.service.launcherPath),
                ),
                Effect.map(liveSessions),
              )
            : Effect.succeed<readonly string[]>([]),
        ),
      )
    : Effect.succeed<readonly string[]>([]);

/** Runs a stage while updates are running, never while paused. */
const unlessPaused =
  (pauseFile: readonly string[] | string) =>
  <TValue, TError, TContext>(
    stage: Effect.Effect<TValue, TError, TContext>,
  ): Effect.Effect<
    TValue,
    RemoteInstallError | TError,
    FileSystem.FileSystem | TContext
  > =>
    assertNotPaused(pauseFile).pipe(Effect.andThen(stage));

/**
 * A restart that fails once the launcher, unit and manifest name the new
 * release leaves that release active but not running: a readiness failure.
 */
const activateOrNotReady = (plan: InstallPlan, nonce: string) =>
  activateRelease(plan, nonce).pipe(
    Effect.mapError((error) =>
      error.code === "step_failed" ? asNotReady(error) : error,
    ),
  );

/**
 * The part of an update that follows the swap, with the timings it adds. A
 * Node that is ready but would not survive a reboot still answers for its
 * Sessions first: a lost Session rolls back whatever the reboot check says.
 */
const swapAndSettle = (
  plan: InstallPlan,
  nonce: string,
  alive: readonly string[],
) =>
  Effect.gen(function* () {
    const [activation, activateMs] = yield* timed(
      activateOrNotReady(plan, nonce).pipe(logStep("swap")),
    );
    const health = yield* Effect.service(NodeHealth);
    const sessionsBack = health.awaitSessions(plan.service.launcherPath, alive);
    // The readiness step ends when the Sessions are back, so a lost Session
    // shows as a failed step before the rollback starts.
    const [ready, readyMs] = yield* Effect.gen(function* () {
      const awaited = yield* timed(
        awaitActivated(plan).pipe(
          Effect.tapError((error) =>
            error.code === "reboot_unsafe" ? sessionsBack : Effect.void,
          ),
        ),
      );
      yield* sessionsBack;
      return awaited;
    }).pipe(logStep("ready"));
    return { activateMs, activation, ready, readyMs };
  });

/**
 * Rechecks the Sessions that were alive before the update against the release
 * it returned to. The rollback already succeeded, so the report carries any
 * Session that did not come back beside it and never hides the rollback.
 */
const sessionsAfterRollback = (
  plan: InstallPlan,
  alive: readonly string[],
  to: string,
) =>
  Effect.service(NodeHealth).pipe(
    Effect.flatMap((health) =>
      health.awaitSessions(plan.service.launcherPath, alive),
    ),
    Effect.as({ to }),
    Effect.catch((error) => Effect.succeed({ sessions: error.message, to })),
  );

/** What an update acts on: the Sessions alive before it, its plan and its root. */
type UpdateTarget = {
  readonly alive: readonly string[];
  readonly plan: InstallPlan;
  readonly root: RootSpec;
};

/**
 * The automatic rollback: first the database restore, which fails closed
 * before anything changes, then the switch back to the previous release and
 * the check that the Sessions came back.
 */
const restoreAndRollBack = (
  target: UpdateTarget,
  nonce: string,
  releases: Releases,
) =>
  restoreBeforeRollback(restoreTargetOf(target.plan), nonce).pipe(
    Effect.flatMap((restore) =>
      rollbackHeld(
        {
          expectActive: target.plan.release.id,
          profile: target.plan.profile,
          root: target.root,
        },
        nonce,
      ).pipe(
        Effect.mapError((failure) => afterRestore(restore, failure, releases)),
        Effect.flatMap((report) =>
          sessionsAfterRollback(target.plan, target.alive, report.to),
        ),
        Effect.map((outcome) =>
          restore === undefined ? outcome : { ...outcome, restore },
        ),
      ),
    ),
    logStep("rollback"),
  );

/**
 * A failure after the swap leaves the new release active and not healthy. An
 * upgrade goes back to the previous release while it still holds the lock, so
 * no other install can slip in; a fresh install reports its own error.
 */
const failAfterSwap = (
  target: UpdateTarget,
  nonce: string,
  error: RemoteInstallError,
) => {
  const { plan } = target;
  const previous = plan.activeManifest.previous;
  if (plan.mode !== "upgrade" || previous === undefined || !rollsBack(error)) {
    return Effect.fail(error);
  }
  const releases = { from: plan.release.id, to: previous };
  return recoverByRollback(
    Effect.fail(asNotReady(error)),
    restoreAndRollBack(target, nonce, releases),
    releases,
  );
};

/** The swap and its health checks; a failure of either rolls an upgrade back. */
const swapOrRollBack = (target: UpdateTarget, nonce: string) =>
  swapAndSettle(target.plan, nonce, target.alive).pipe(
    Effect.catch((error) => failAfterSwap(target, nonce, error)),
  );

/** Uploads and verifies the release, takes the restore point, then drains an upgrade, none of it while paused. */
const stageRelease = (
  plan: InstallPlan,
  nonce: string,
  pauseFile: readonly string[] | string,
) =>
  Effect.gen(function* () {
    const gate = unlessPaused(pauseFile);
    const [, uploadMs] = yield* timed(
      gate(uploadRelease(plan, nonce).pipe(logStep("upload"))),
    );
    const [, verifyMs] = yield* timed(
      gate(verifyRelease(plan, nonce).pipe(logStep("verify"))),
    );
    // Before the drain: a locked database waits here, with no hold placed and
    // no Session snapshot taken. The version it reads does not change while the
    // Node runs.
    yield* gate(markRestorePoint(restoreTargetOf(plan), nonce));
    if (plan.mode === "upgrade") {
      const drain = yield* Effect.service(NodeDrain);
      yield* gate(drain(plan.service, nonce).pipe(logStep("drain")));
    }
    return { uploadMs, verifyMs };
  });

/**
 * Runs the update under the install lock, rollback included. Pruning runs
 * after the new release qualifies, outside the rollback handler.
 */
export const applyWithRollback = (
  root: RootSpec,
  plan: InstallPlan,
  pauseFile: readonly string[] | string,
) =>
  withInstallLock({ ...plan.lock, root: plan.root }, (nonce) =>
    Effect.gen(function* () {
      const { uploadMs, verifyMs } = yield* stageRelease(
        plan,
        nonce,
        pauseFile,
      );
      const alive = yield* sessionsBefore(plan);
      yield* assertNotPaused(pauseFile);
      const { activateMs, activation, ready, readyMs } = yield* swapOrRollBack(
        { alive, plan, root },
        nonce,
      );
      const pruned = yield* pruneReleases(plan, nonce).pipe(logStep("prune"));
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
  /** The kill-switch flag files; this machine's machine-wide pause when absent. */
  readonly pauseFile?: readonly string[] | string;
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
      const pauseFile = input.pauseFile ?? (yield* machinePauseFile);
      yield* assertNotPaused(pauseFile);
      const [facts, probeMs] = yield* timed(
        probeFor(input).pipe(logStep("probe")),
      );
      const plan = yield* blocked(
        input.request.host,
        facts,
        planInstall({ ...input, facts }),
      );
      if (input.accept !== undefined) yield* input.accept(plan);
      const applied = yield* applyWithRollback(input.root, plan, pauseFile);
      return { ...applied, facts, plan, probeMs };
    }),
  ).pipe(
    Effect.map(([{ probeMs, ...report }, totalMs]) => ({
      ...report,
      timings: { ...report.timings, probeMs, totalMs },
    })),
  );

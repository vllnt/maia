import type {
  RemoteNodeRecord,
  RemoteNodeRegisterPlan,
} from "@maiaos/protocol";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  type Exit,
  FiberSet,
  type FileSystem,
  type Layer,
  type Option,
  type Scope,
} from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { RemoteCommand } from "../command/index.js";
import {
  type HostFacts,
  type InstallPlan,
  parseRootSpec,
  planInstall,
  type PlanOutcome,
  type RootSpec,
} from "../host/index.js";
import {
  installRemoteNode,
  probeHost,
  readReleaseArtifacts,
  type ReleaseDefault,
  releaseManifestOf,
  RemoteInstallError,
  uninstallRemoteNode,
} from "../install/index.js";

import type { InstallInput } from "./contract.js";
import { previewKey } from "./contract.js";
import { type GreetingTarget, greetRemoteNode } from "./greeting.js";
import type { JobOutcome, RemoteNodeStore } from "./store.js";
import { planDigest } from "./summary.js";

/** How the Node reaches a host: `ssh` in production, a local shell in tests. */
export type RemoteHostLayer = (
  host: string,
) => Layer.Layer<RemoteCommand, never, ChildProcessSpawner>;

export type RemotePlatform = ChildProcessSpawner | FileSystem.FileSystem;

export type PreviewOutcome = {
  readonly facts: HostFacts;
  readonly outcome: PlanOutcome;
};

type PreviewEntry = {
  readonly done: Deferred.Deferred<PreviewOutcome, RemoteInstallError>;
  finishedAt?: number;
};

/** A probe and plan stay reusable this long after they finish. */
const PREVIEW_REUSE_MS = 60_000;
const MAXIMUM_PREVIEW_JOBS = 16;
const MAX_ERROR_LENGTH = 2048;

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

const rootOf = (root: string): Effect.Effect<RootSpec, RemoteInstallError> => {
  const spec = parseRootSpec(root);
  return spec === undefined
    ? Effect.fail(
        new RemoteInstallError({
          code: "artifacts_invalid",
          message:
            "The root must be '~/<dir>' or an absolute path of plain names.",
        }),
      )
    : Effect.succeed(spec);
};

const overridesOf = (input: InstallInput) => ({
  ...(input.claudeBin === undefined ? {} : { claude: input.claudeBin }),
  ...(input.codexBin === undefined ? {} : { codex: input.codexBin }),
});

const requestOf = (parameters: InstallInput) => ({
  host: parameters.host,
  keepReleases: parameters.keep,
  profile: parameters.profile,
});

/** An install's inputs with its release manifest named. */
type ReleasedInput = InstallInput & { readonly release: string };

/** Names the release: the one given, else the installed release of the version this Node runs. */
const withRelease = (
  fallback: ReleaseDefault,
  input: InstallInput,
): Effect.Effect<ReleasedInput, RemoteInstallError, FileSystem.FileSystem> =>
  releaseManifestOf(input.release, fallback).pipe(
    Effect.map((release) => ({ ...input, release })),
  );

const artifactsOf = (input: ReleasedInput) =>
  readReleaseArtifacts({
    releaseManifest: input.release,
    runtime: input.nodeRuntime,
  });

const probeAndPlan = (input: ReleasedInput) =>
  Effect.gen(function* () {
    const root = yield* rootOf(input.root);
    const facts = yield* probeHost({
      executables: overridesOf(input),
      profile: input.profile,
      root,
    });
    const artifacts = yield* artifactsOf(input);
    return {
      facts,
      outcome: planInstall({ artifacts, facts, request: requestOf(input) }),
    };
  });

const errorText = (error: RemoteInstallError): string => {
  const text = [error.message, error.detail, error.remedy]
    .filter((part) => part !== undefined && part !== "")
    .join("\n");
  return text.length > MAX_ERROR_LENGTH
    ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…`
    : text;
};

const failedWith = (
  state: "install_failed" | "remove_failed",
  code: string,
  message: string,
): JobOutcome => ({ patch: { error: { code, message } }, state });

const planChanged = (expected: string) => (plan: InstallPlan) =>
  planDigest(plan) === expected
    ? Effect.void
    : Effect.fail(
        new RemoteInstallError({
          code: "plan_changed",
          message:
            "The host or the artifacts changed since the preview; nothing was written. Run maia node install again.",
        }),
      );

const installedOutcome = (
  report: Effect.Success<ReturnType<typeof installRemoteNode>>,
): Effect.Effect<JobOutcome> =>
  Effect.map(Clock.currentTimeMillis, (now): JobOutcome => ({
    patch: {
      executors: report.plan.executors,
      installedAt: new Date(now).toISOString(),
      maiaVersion: report.plan.release.maiaVersion,
      releaseId: report.plan.release.id,
    },
    state: "ready",
  }));

const installJob = (
  fallback: ReleaseDefault,
  input: {
    readonly parameters: InstallInput;
    readonly planDigest: string;
  },
): Effect.Effect<JobOutcome, never, RemoteCommand | RemotePlatform> =>
  Effect.all({
    artifacts: withRelease(fallback, input.parameters).pipe(
      Effect.flatMap(artifactsOf),
    ),
    root: rootOf(input.parameters.root),
  }).pipe(
    Effect.flatMap(({ artifacts, root }) =>
      installRemoteNode({
        accept: planChanged(input.planDigest),
        artifacts,
        executables: overridesOf(input.parameters),
        request: requestOf(input.parameters),
        root,
      }),
    ),
    Effect.flatMap(installedOutcome),
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.succeed(
        failedWith("install_failed", error.code, errorText(error)),
      ),
    ),
  );

const REMOVED: JobOutcome = { patch: { remaining: [] }, state: "removed" };

const removeJob = (input: {
  readonly node: RemoteNodeRecord;
  readonly purge: boolean;
}): Effect.Effect<JobOutcome, never, RemoteCommand> =>
  // A registered Node has no root, and its removal starts no job; a missing
  // root fails closed in rootOf (remove_failed) and uninstalls nothing.
  rootOf(input.node.root ?? "").pipe(
    Effect.flatMap((root) =>
      uninstallRemoteNode({
        profile: input.node.profile,
        purge: input.purge,
        root,
      }),
    ),
    Effect.map((report): JobOutcome => ({
      patch: { remaining: report.remaining.slice(0, 64) },
      state: "removed",
    })),
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.succeed(
        error.code === "not_installed"
          ? REMOVED
          : failedWith("remove_failed", error.code, errorText(error)),
      ),
    ),
  );

/** A defect or interruption still ends the job in the registry, as failed. */
const defectOutcome = (state: "install_failed" | "remove_failed"): JobOutcome =>
  failedWith(state, "internal_error", "The job stopped unexpectedly.");

type JobsInput = {
  readonly hostLayer: RemoteHostLayer;
  readonly platform: Layer.Layer<RemotePlatform>;
  /** What names the release of an install that names none. */
  readonly release: ReleaseDefault;
  readonly store: RemoteNodeStore;
};

/** The state one jobs service keeps for the Node's lifetime. */
type JobsState = JobsInput & {
  readonly fibers: FiberSet.FiberSet;
  readonly previews: Map<string, PreviewEntry>;
  readonly running: Map<string, Deferred.Deferred<boolean>>;
};

const onHost = <TValue, TError>(
  state: JobsState,
  host: string,
  effect: Effect.Effect<TValue, TError, RemoteCommand | RemotePlatform>,
): Effect.Effect<TValue, TError> =>
  effect.pipe(
    Effect.provide(state.hostLayer(host)),
    Effect.provide(state.platform),
  );

const evictPreviews = (state: JobsState) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    [...state.previews.entries()]
      .filter(
        ([, entry]) =>
          entry.finishedAt !== undefined &&
          now - entry.finishedAt > PREVIEW_REUSE_MS,
      )
      .forEach(([key]) => state.previews.delete(key));
  });

const tooManyProbes = () =>
  new RemoteInstallError({
    code: "step_failed",
    message: "Too many remote probes are running; retry shortly.",
  });

/** Settles the entry; a failed or blocked probe leaves the cache so a retry probes again. */
const settlePreview =
  (state: JobsState, key: string, entry: PreviewEntry) =>
  (exit: Exit.Exit<PreviewOutcome, RemoteInstallError>) =>
    Deferred.done(entry.done, exit).pipe(
      Effect.andThen(Clock.currentTimeMillis),
      Effect.map((now) => {
        entry.finishedAt = now;
        if (exit._tag === "Failure" || exit.value.outcome._tag === "Blocked")
          state.previews.delete(key);
      }),
    );

const startPreview = (
  state: JobsState,
  key: string,
  parameters: ReleasedInput,
) =>
  Effect.gen(function* () {
    if (state.previews.size >= MAXIMUM_PREVIEW_JOBS)
      return yield* Effect.fail(tooManyProbes());
    const entry: PreviewEntry = {
      done: yield* Deferred.make<PreviewOutcome, RemoteInstallError>(),
    };
    state.previews.set(key, entry);
    yield* FiberSet.run(
      state.fibers,
      onHost(state, parameters.host, probeAndPlan(parameters)).pipe(
        Effect.exit,
        Effect.flatMap(settlePreview(state, key, entry)),
      ),
    );
    return entry;
  });

/** A new probe names its release first, so an install without a default stops before the Node reads any host. */
const preview =
  (state: JobsState): RemoteNodeJobs["preview"] =>
  (parameters, waitMs) =>
    Effect.gen(function* () {
      yield* evictPreviews(state);
      const key = previewKey(parameters);
      const entry =
        state.previews.get(key) ??
        (yield* withRelease(state.release, parameters).pipe(
          Effect.provide(state.platform),
          Effect.flatMap((released) => startPreview(state, key, released)),
        ));
      return yield* Deferred.await(entry.done).pipe(
        Effect.exit,
        Effect.timeoutOption(Duration.millis(waitMs)),
      );
    });

type Job = {
  readonly commandId: string;
  readonly failed: "install_failed" | "remove_failed";
  readonly name: string;
  readonly work: Effect.Effect<JobOutcome>;
};

/** One job per Node name; it always records how it ended, then wakes waiters. */
const runJob = (state: JobsState, job: Job) =>
  Effect.gen(function* () {
    const done = yield* Deferred.make<boolean>();
    state.running.set(job.name, done);
    const finish = Effect.andThen(
      Deferred.succeed(done, true),
      Effect.sync(() => {
        if (state.running.get(job.name) === done)
          state.running.delete(job.name);
      }),
    );
    yield* FiberSet.run(
      state.fibers,
      job.work.pipe(
        Effect.catchCause(() => Effect.succeed(defectOutcome(job.failed))),
        Effect.flatMap((outcome) =>
          state.store.finishJob({
            commandId: job.commandId,
            name: job.name,
            outcome,
          }),
        ),
        Effect.ignore,
        Effect.ensuring(finish),
      ),
    );
  });

const awaitJob =
  (state: JobsState): RemoteNodeJobs["awaitJob"] =>
  (name, waitMs) => {
    const done = state.running.get(name);
    return done === undefined
      ? Effect.void
      : Deferred.await(done).pipe(
          Effect.timeoutOption(Duration.millis(waitMs)),
          Effect.asVoid,
        );
  };

const startInstall =
  (state: JobsState): RemoteNodeJobs["startInstall"] =>
  (job) =>
    runJob(state, {
      commandId: job.commandId,
      failed: "install_failed",
      name: job.parameters.name,
      work: onHost(state, job.parameters.host, installJob(state.release, job)),
    });

export const makeRemoteNodeJobs = (
  input: JobsInput,
): Effect.Effect<RemoteNodeJobs, never, Scope.Scope> =>
  Effect.map(FiberSet.make(), (fibers) => {
    const state: JobsState = {
      ...input,
      fibers,
      previews: new Map(),
      running: new Map(),
    };
    return {
      awaitJob: awaitJob(state),
      greet: (target) => onHost(state, target.host, greetRemoteNode(target)),
      preview: preview(state),
      startInstall: startInstall(state),
      startRemove: (job) =>
        runJob(state, {
          commandId: job.commandId,
          failed: "remove_failed",
          name: job.node.name,
          work: onHost(state, job.node.host, removeJob(job)),
        }),
    };
  });

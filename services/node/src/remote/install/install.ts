import { Effect, type FileSystem } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { RemoteCommand } from "../command/index.js";
import {
  type ExecutableOverrides,
  type HostFacts,
  type InstallPlan,
  type InstallRequest,
  planInstall,
  type ReleaseArtifacts,
  type RootSpec,
} from "../host/index.js";

import { type ReadyReport, timed } from "./health/index.js";
import { assertNotPaused, machinePauseFile } from "./pause/index.js";
import { logStep, probeHost, RemoteInstallError } from "./step/index.js";
import { applyWithRollback } from "./update.js";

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

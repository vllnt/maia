import { dirname, join } from "node:path";

import { Config, DateTime, Effect, FileSystem, Option, Schema } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { scriptNonce } from "../remote/host/index.js";
import {
  acquireProcessOwnedLock,
  makeNodeRuntimeError,
  type NodeRuntimeError,
  ProfilePaths,
} from "../runtime/index.js";

import { runProcess } from "./child-process.js";
import {
  bundleIn,
  channelOfVersion,
  compareVersions,
  encodeSelection,
  installableVersion,
  launcherScript,
  quoted,
  refuse,
  type ReleaseLayout,
  type ReleaseProgram,
  type Selection,
  versionDirectory,
} from "./layout.js";
import { type PruneReport, pruneVersions } from "./prune.js";
import { type InstallRecord, sha256Hex } from "./records.js";
import {
  markRestorePoint,
  type PlannedRestore,
  planRestore,
  restoreBackup,
  type RunScript,
} from "./restore/index.js";
import {
  ensureDirectory,
  homeFacts,
  nonce,
  readStatus,
  type ReleaseStatus,
  replaceAtomically,
  resolveHome,
  sweepTemporaries,
  withInstallLock,
} from "./store.js";
import { listUpdates, retireUpdates } from "./update-record.js";

const PLAN_SCHEMA = "maia.release-plan/v2";
const STATE_CHECK_DEADLINE = "30 seconds";
/** A restore copies and checks the whole database. */
const RESTORE_DEADLINE = "10 minutes";

const NOT_SWITCHABLE = {
  diverged:
    "its migration history differs from the target's; run the build that wrote it",
  unreadable: "the target cannot read it",
} as const;

export type UseConfirmation =
  | { readonly digest: string; readonly kind: "digest" }
  | { readonly kind: "none" }
  | { readonly kind: "yes" };

export type PlanInput = {
  /** The Node.js binary the launcher will pin; the one running this command. */
  readonly interpreter: string;
  readonly layout: ReleaseLayout;
  readonly profile: string;
  readonly runtimeRootOverride?: string;
  /** An exact version, `nightly`, `canary` or `previous`. */
  readonly target: string;
};

export type UseInput = PlanInput & { readonly confirmation: UseConfirmation };

type ProfileInput = Pick<PlanInput, "profile" | "runtimeRootOverride">;

export type UsePlan = {
  readonly artifacts: Pick<InstallRecord, "projectSha256" | "tarballs">;
  readonly digest: string;
  readonly from?: string;
  readonly interpreter: string;
  readonly profile: string;
  /** For data newer than the target reads: the migration backup the switch puts back first. */
  readonly restore?: PlannedRestore;
  readonly state: {
    readonly fingerprint: string;
    readonly schemaVersion?: number;
    /** `migrates`: the target migrates the data at its first start, after a backup. `newer`: the switch restores `restore` first. */
    readonly verdict: "absent" | "migrates" | "newer" | "readable";
  };
  readonly to: string;
  /** True when the selection already is this version and interpreter. */
  readonly unchanged: boolean;
};

type PlanBody = Omit<UsePlan, "digest" | "unchanged">;

export type UseResult = {
  readonly applied: boolean;
  readonly plan: UsePlan;
  /** After an applied switch: the installs it removed and why each other one stays. */
  readonly pruned?: PruneReport;
  /** What the restore before the switch did, when the plan restores a backup. */
  readonly restored?: string;
};

const resolveTarget = (target: string, status: ReleaseStatus) =>
  Effect.gen(function* () {
    if (target === "previous") {
      return (
        status.selection?.previous ??
        (yield* Effect.fail(
          refuse("No previous version is recorded; select a version first."),
        ))
      );
    }
    if (target === "nightly" || target === "canary") {
      const newest = status.installed
        .map(({ version }) => version)
        .filter((version) => channelOfVersion(version) === target)
        .toSorted(compareVersions)
        .at(-1);
      return (
        newest ??
        (yield* Effect.fail(
          refuse(
            `No ${target} build is installed; run 'maia-node release install ${target}'.`,
          ),
        ))
      );
    }
    return yield* installableVersion(target);
  });

const stateCheckSchema = Schema.Struct({
  ok: Schema.Literal(true),
  result: Schema.Struct({
    command: Schema.Literal("state.check"),
    profiles: Schema.Tuple([
      Schema.Struct({
        database: Schema.Struct({
          present: Schema.Boolean,
          schemaVersion: Schema.optional(Schema.Number),
          verdict: Schema.Literals([
            "absent",
            "diverged",
            "migrates",
            "newer",
            "readable",
            "unreadable",
          ]),
        }),
        profile: Schema.String,
      }),
    ]),
    schema: Schema.Literal("maia.state-check/v1"),
    startGuard: Schema.optional(Schema.Literal(true)),
    version: Schema.String,
  }),
});
/** Reads the `--json` output of a build's `state check`. */
export const decodeStateCheckOutput = Schema.decodeUnknownEffect(
  Schema.fromJsonString(stateCheckSchema),
);

const optionalVariable = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Effect.orDie,
    Effect.map(Option.getOrUndefined),
  );

/**
 * The target's `state check` gets this Maia home and what places the
 * profile's state for a Node: `HOME`, and `XDG_STATE_HOME` on Linux. It so
 * reads the same `config.toml` (and `runtime.root`) and the same database as
 * this command and the Node.
 */
const childEnvironment = (home: string) =>
  Effect.gen(function* () {
    const userHome = yield* optionalVariable("HOME");
    const stateHome = yield* optionalVariable("XDG_STATE_HOME");
    return {
      ...(userHome === undefined ? {} : { ["HOME"]: userHome }),
      ...(stateHome === undefined ? {} : { ["XDG_STATE_HOME"]: stateHome }),
      ["MAIA_HOME"]: home,
    };
  });

const runTargetStateCheck = (input: PlanInput, version: string) =>
  Effect.gen(function* () {
    return yield* runProcess(
      `maia-node ${version} state check`,
      ChildProcess.make(
        input.interpreter,
        [
          bundleIn(versionDirectory(input.layout, version), "maia-node"),
          "state",
          "check",
          "--profile",
          input.profile,
          "--json",
        ],
        {
          env: yield* childEnvironment(input.layout.root),
          extendEnv: false,
          stderr: "pipe",
          stdin: "ignore",
          stdout: "pipe",
        },
      ),
      STATE_CHECK_DEADLINE,
    );
  });

/** The database verdict of a check that names this build and profile, declares the start guard and allows a switch. */
const readableDatabase = (
  input: PlanInput,
  version: string,
  checked: typeof stateCheckSchema.Type,
) => {
  const [profile] = checked.result.profiles;
  if (checked.result.version !== version || profile.profile !== input.profile) {
    return Effect.fail(
      refuse(
        `The build in versions/${version} reports ${quoted(checked.result.version)}; it is not the installed release.`,
      ),
    );
  }
  if (checked.result.startGuard !== true) {
    return Effect.fail(
      refuse(
        `Build ${version} does not declare the start guard, so it would not stop itself when another version is selected. Use a newer build.`,
      ),
    );
  }
  const { schemaVersion, verdict } = profile.database;
  return verdict === "diverged" || verdict === "unreadable"
    ? Effect.fail(refuseVerdict(verdict, input.profile, version))
    : Effect.succeed({
        verdict,
        ...(schemaVersion === undefined ? {} : { schemaVersion }),
      });
};

/** Asks the target build, not this one, whether it can read the profile's data. */
const readableState = (input: PlanInput, version: string) =>
  Effect.gen(function* () {
    const result = yield* runTargetStateCheck(input, version);
    const checked = yield* decodeStateCheckOutput(result.stdout).pipe(
      Effect.mapError(() =>
        refuse(
          `Build ${version} could not check profile ${input.profile}${result.exitCode === 0 ? "" : ` (exit ${String(result.exitCode)})`}: ${quoted(result.stderr.trim().split("\n")[0] ?? "")}. A build without 'state check' cannot be switched to.`,
        ),
      ),
    );
    return yield* readableDatabase(input, version, checked);
  });

/** Where the profile keeps its database. */
export const locateDatabase = (input: ProfileInput) =>
  ProfilePaths.use((paths) =>
    paths.locateDatabase({
      profile: input.profile,
      ...(input.runtimeRootOverride === undefined
        ? {}
        : { runtimeRootOverride: input.runtimeRootOverride }),
    }),
  ).pipe(Effect.provide(ProfilePaths.layer));

const fingerprintOf = (
  input: PlanInput,
  database: { readonly schemaVersion?: number; readonly verdict: string },
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* locateDatabase(input);
    const info = yield* fileSystem.stat(path).pipe(Effect.option);
    return sha256Hex(
      JSON.stringify({
        mtimeMs: Option.flatMap(info, (found) => found.mtime).pipe(
          Option.map((date) => date.getTime()),
          Option.getOrUndefined,
        ),
        schemaVersion: database.schemaVersion,
        size: Option.map(info, (found) => String(found.size)).pipe(
          Option.getOrUndefined,
        ),
        verdict: database.verdict,
      }),
    );
  });

const digestOf = (plan: PlanBody): string =>
  sha256Hex(
    JSON.stringify({
      artifacts: plan.artifacts,
      from: plan.from,
      interpreter: plan.interpreter,
      profile: plan.profile,
      restore: plan.restore,
      schema: PLAN_SCHEMA,
      state: plan.state,
      to: plan.to,
    }),
  );

/** Runs a restore script with `sh -c`, with no environment beyond a fixed `PATH`. */
const scriptRunner = Effect.map(
  ChildProcessSpawner,
  (spawner): RunScript =>
    (name, script) =>
      runProcess(
        `maia-node release ${name}`,
        ChildProcess.make("/bin/sh", ["-c", script], {
          env: { ["PATH"]: "/usr/bin:/bin" },
          extendEnv: false,
          stderr: "pipe",
          stdin: "ignore",
          stdout: "pipe",
        }),
        RESTORE_DEADLINE,
      ).pipe(Effect.provideService(ChildProcessSpawner, spawner)),
);

/** What a restore script needs of this profile: the home, its state directory and the runtime that reads SQLite. */
const restoreStep = (
  input: ProfileInput & {
    readonly interpreter: string;
    readonly layout: ReleaseLayout;
  },
) =>
  Effect.gen(function* () {
    return {
      home: input.layout.root,
      nonce: yield* scriptNonce,
      runtime: input.interpreter,
      stateDirectory: dirname(yield* locateDatabase(input)),
    };
  });

const refuseVerdict = (
  verdict: keyof typeof NOT_SWITCHABLE,
  profile: string,
  version: string,
) =>
  refuse(
    `Profile ${profile} is ${verdict} for ${version}: ${NOT_SWITCHABLE[verdict]}. Nothing was changed.`,
  );

/** The home serves the profile its first selection named; no other profile switches it. */
export const requireBoundProfile = (
  selection: Selection | undefined,
  profile: string,
) =>
  selection === undefined || selection.profile === profile
    ? Effect.void
    : Effect.fail(
        refuse(
          `This Maia home serves profile ${quoted(selection.profile)}; it cannot switch profile ${quoted(profile)}. Nothing was changed.`,
        ),
      );

const requireInstalled = (status: ReleaseStatus, version: string) => {
  const record = status.installed.find((found) => found.version === version);
  return record === undefined
    ? Effect.fail(
        refuse(
          `Version ${version} is not installed; run 'maia-node release install ${version}'.`,
        ),
      )
    : Effect.succeed(record);
};

const artifactsOf = (record: InstallRecord) => ({
  projectSha256: record.projectSha256,
  tarballs: record.tarballs.toSorted((left, right) =>
    left.name.localeCompare(right.name),
  ),
});

/** For data newer than `to` reads: the backup the switch away from `to` left, or a refusal. */
const restoreFor = (
  input: PlanInput,
  to: string,
  verdict: UsePlan["state"]["verdict"],
) =>
  Effect.gen(function* () {
    if (verdict !== "newer") return;
    return yield* planRestore(yield* scriptRunner, {
      ...(yield* restoreStep(input)),
      release: to,
    });
  });

/** The plan for this switch, computed from the files and the target build as they are now. */
export const planFor = (input: PlanInput) =>
  Effect.gen(function* () {
    const status = yield* readStatus(input.layout);
    const { selection } = status;
    yield* requireBoundProfile(selection, input.profile);
    const to = yield* resolveTarget(input.target, status);
    const record = yield* requireInstalled(status, to);
    const database = yield* readableState(input, to);
    const restore = yield* restoreFor(input, to, database.verdict);
    const body = {
      artifacts: artifactsOf(record),
      ...(selection === undefined ? {} : { from: selection.current }),
      interpreter: input.interpreter,
      profile: input.profile,
      ...(restore === undefined ? {} : { restore }),
      state: {
        fingerprint: yield* fingerprintOf(input, database),
        ...database,
      },
      to,
    } satisfies PlanBody;
    const unchanged =
      selection?.current === to && selection.interpreter === input.interpreter;
    return {
      plan: { ...body, digest: digestOf(body), unchanged } satisfies UsePlan,
      selection,
    };
  });

const ensureBinDirectory = (layout: ReleaseLayout) =>
  ensureDirectory(layout.binDirectory, { label: "bin/", privateMode: true });

const PROGRAM_NAMES = [
  "maia",
  "maia-node",
] as const satisfies readonly ReleaseProgram[];

/** The launchers do not name a version, so writing them again is safe and repairs a missing one. */
const writeLaunchers = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    yield* ensureBinDirectory(layout);
    yield* Effect.forEach(
      PROGRAM_NAMES,
      (program) => {
        const path = join(layout.binDirectory, program);
        return sweepTemporaries(path).pipe(
          Effect.andThen(
            replaceAtomically(path, launcherScript(layout, program), 0o755),
          ),
        );
      },
      { discard: true },
    );
  });

/** What `current` holds after this plan applies to the selection read under the locks. */
export const nextSelection = (
  plan: UsePlan,
  selection: Selection | undefined,
): Selection => {
  const previous =
    selection !== undefined && selection.current !== plan.to
      ? selection.current
      : selection?.previous;
  return {
    current: plan.to,
    interpreter: plan.interpreter,
    ...(previous === undefined ? {} : { previous }),
    profile: plan.profile,
  };
};

/** A switch that fails after its restore says so: the data is already back, and the selection still names the newer build. */
const afterRestore = (restored: string | undefined, to: string) =>
  Effect.mapError((error: NodeRuntimeError) =>
    restored === undefined
      ? error
      : makeNodeRuntimeError(
          error.code,
          `${restored} The switch to ${to} then failed: ${error.message} Run 'maia-node release use ${to}' again before you start the Node; the selection still names the newer build, which would migrate the data again.`,
          error.retryable,
        ),
  );

/** The restore point of the switch, which a later switch back reads, then the selection. */
const markAndSelect = (
  input: ProfileInput & { readonly layout: ReleaseLayout },
  plan: UsePlan,
  selection: Selection | undefined,
) =>
  Effect.gen(function* () {
    yield* markRestorePoint(yield* scriptRunner, {
      ...(yield* restoreStep({ ...input, interpreter: plan.interpreter })),
      from: selection?.current ?? "",
      to: plan.to,
    });
    yield* replaceAtomically(
      input.layout.pointer,
      encodeSelection(nextSelection(plan, selection)),
      0o644,
    );
  });

/**
 * Under the install and profile locks: the launchers, the restore the plan
 * names, the restore point of the switch, which a later switch back reads,
 * and the selection, whose rename of `current` is the commit point. Returns
 * what the restore did.
 */
export const commit = (
  input: ProfileInput & { readonly layout: ReleaseLayout },
  plan: UsePlan,
  selection: Selection | undefined,
) =>
  Effect.gen(function* () {
    const { layout } = input;
    yield* sweepTemporaries(layout.pointer);
    yield* writeLaunchers(layout);
    if (plan.unchanged) return;
    const run = yield* scriptRunner;
    const step = { ...input, interpreter: plan.interpreter };
    const restored =
      plan.restore === undefined
        ? undefined
        : yield* restoreBackup(run, {
            ...(yield* restoreStep(step)),
            planned: plan.restore,
            release: plan.to,
          });
    yield* markAndSelect(input, plan, selection).pipe(
      afterRestore(restored, plan.to),
    );
    return restored;
  });

const acquireProfileLock = (input: ProfileInput) =>
  Effect.gen(function* () {
    const paths = yield* ProfilePaths.use((profilePaths) =>
      profilePaths.resolve({
        profile: input.profile,
        ...(input.runtimeRootOverride === undefined
          ? {}
          : { runtimeRootOverride: input.runtimeRootOverride }),
      }),
    ).pipe(Effect.provide(ProfilePaths.layer));
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* acquireProcessOwnedLock(paths.lockPath, {
      instanceId: `${String(process.pid)}-${yield* nonce}`,
      pid: process.pid,
      startedAt,
    }).pipe(
      Effect.mapError((error) =>
        error.code === "already_running"
          ? makeNodeRuntimeError(
              "node_running",
              `A Maia Node is running on profile ${input.profile}; stop it, then run this again. Nothing was changed.`,
              true,
            )
          : error,
      ),
    );
  });

export const withProfileLock = <TSuccess, TError, TServices>(
  input: ProfileInput,
  body: Effect.Effect<TSuccess, TError, TServices>,
) =>
  Effect.acquireUseRelease(
    acquireProfileLock(input),
    () => body,
    (lock) => lock.release.pipe(Effect.ignore),
  );

const confirmed = (confirmation: UseConfirmation, plan: UsePlan) =>
  confirmation.kind === "yes" ||
  (confirmation.kind === "digest" && confirmation.digest === plan.digest);

/**
 * Under both locks, in the home's real path: the plan again, the
 * confirmation check, the commit, then the clean-up, which also refuses
 * each removal once the home as the command `named` it leads elsewhere.
 */
const applyLocked = (input: UseInput, named: ReleaseLayout) =>
  Effect.gen(function* () {
    const { plan, selection } = yield* planFor(input);
    if (!confirmed(input.confirmation, plan)) {
      return yield* Effect.fail(
        refuse(
          "The plan changed since it was previewed (a version, the profile's data or the target's files). Preview it again.",
        ),
      );
    }
    if (!plan.unchanged) yield* retireUpdates(input.layout);
    const restored = yield* commit(input, plan, selection);
    const pruned = plan.unchanged
      ? undefined
      : yield* pruneVersions(input.layout, {
          command: [],
          facts: homeFacts(input.layout, listUpdates),
          named,
        });
    return {
      applied: !plan.unchanged,
      plan,
      ...(pruned === undefined ? {} : { pruned }),
      ...(restored === undefined ? {} : { restored }),
    } satisfies UseResult;
  });

/**
 * Previews, or with a confirmation applies, a switch of the selected version.
 * The target build reads the profile's data (`absent` or `readable`), or
 * migrates it at its first start (`migrates`), after the backup the Node
 * writes first. For data newer than the target reads (`newer`), the switch
 * needs the restore point and backup that the switch away from the target
 * left, and restores that backup first. Applying takes the install lock and then the
 * profile's instance lock, so a running Node stops it, recomputes the plan
 * under both locks, and refuses a confirmation bound to another plan. A
 * switch ends the updates that had not finished, so none of them applies later.
 * An applied switch then removes the installs the home no longer keeps
 * (`pruneVersions`).
 */
export const useRelease = (input: UseInput) =>
  Effect.gen(function* () {
    if (input.confirmation.kind === "none") {
      const { plan } = yield* planFor(input);
      return { applied: false, plan } satisfies UseResult;
    }
    const status = yield* readStatus(input.layout);
    yield* requireBoundProfile(status.selection, input.profile);
    yield* resolveTarget(input.target, status);
    const located = { ...input, layout: yield* resolveHome(input.layout) };
    return yield* withInstallLock(
      located.layout,
      withProfileLock(located, applyLocked(located, input.layout)),
    );
  });

import { Effect, type FileSystem } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { LOCAL_HOST, type RemoteCommand } from "./command/index.js";
import {
  assessHost,
  type Blocker,
  DEFAULT_KEEP_RELEASES,
  type HostFacts,
  type InstallPlan,
  jsonLine,
  planInstall,
  type ReleaseArtifacts,
  type RootSpec,
  withoutTerminalControls,
} from "./host/index.js";
import {
  installRemoteNode,
  type InstallReport,
  machinePauseFile,
  migrateUpdaterFiles,
  pauseFileOf,
  pauseFilesOf,
  pauseUpdates,
  probeHost,
  readReleaseArtifacts,
  type ReadyReport,
  type ReleaseDefault,
  releaseManifestOf,
  RemoteInstallError,
  resumeUpdates,
  rollbackRemoteNode,
  type RollbackReport,
  uninstallRemoteNode,
} from "./install/index.js";
import { factsSummary, planSummary } from "./registry/index.js";
import {
  clearRepair,
  contractAnswer,
  installForUpdate,
  liveOperations,
  type LivePlatform,
  lockPathOf,
  readUpdaterConfig,
  runUpdate,
  stateFileOf,
  type UpdateDrain,
  type UpdaterConfig,
  type UpdateReport,
  updaterProfileOf,
  withUpdateLock,
} from "./update/index.js";

const EXIT_OK = 0;
const EXIT_USAGE = 64;
const EXIT_UNAVAILABLE = 69;
const EXIT_TEMPORARY = 75;
const EXIT_FAILED = 70;

export type RemoteCliIo = {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
};

export type RemoteTarget = {
  readonly host: string;
  readonly json: boolean;
  readonly profile: string;
  readonly root: RootSpec;
  readonly rootText: string;
};

/** A command's exit code, its human text and its `--json` result. */
export type Reply = {
  readonly code: number;
  readonly human: string;
  readonly result: unknown;
};

type ReplyEffect = Effect.Effect<
  Reply,
  RemoteInstallError,
  ChildProcessSpawner | FileSystem.FileSystem | RemoteCommand
>;

/**
 * Human text may quote what a remote host printed, so every control
 * character but tab and newline becomes `?` before it reaches a terminal.
 */
const printable = withoutTerminalControls;

const mebibytes = (bytes: number): string =>
  `${(bytes / 1_048_576).toFixed(1)} MiB`;

const seconds = (milliseconds: number): string =>
  `${(milliseconds / 1000).toFixed(1)} s`;

const remedyLine = (blocker: Blocker): string =>
  blocker.remedy === undefined ? "" : `\n    ${blocker.remedy}`;

const blockerLines = (blockers: readonly Blocker[]): string =>
  blockers
    .map(
      (blocker) =>
        `  - ${blocker.code}: ${blocker.message}${remedyLine(blocker)}`,
    )
    .join("\n");

const UNKNOWN_DISTRIBUTION_HINT =
  "Maia names only distributions it knows; run `cat /etc/os-release` on the host to see yours.";

export const supportedLine = (host: string, facts: HostFacts): string =>
  `${host} can run a contained Maia Node (${facts.distro || facts.os}, Linux ${facts.kernel}, Landlock ABI ${String(facts.landlockAbi ?? "unknown")}).\n${facts.distro === "" ? `${UNKNOWN_DISTRIBUTION_HINT}\n` : ""}`;

type ProbeCommand = RemoteTarget & {
  readonly release?: string;
  readonly runtime?: string;
};

type ProbeResult = {
  readonly blockers: readonly Blocker[];
  readonly facts: HostFacts;
  readonly plan?: InstallPlan;
};

const planned = (command: ProbeCommand, facts: HostFacts) =>
  command.release === undefined || command.runtime === undefined
    ? Effect.succeed<ProbeResult>({
        blockers: assessHost(facts, command.profile),
        facts,
      })
    : readReleaseArtifacts({
        releaseManifest: command.release,
        runtime: command.runtime,
      }).pipe(
        Effect.map((artifacts): ProbeResult => {
          const outcome = planInstall({
            artifacts,
            facts,
            request: {
              host: command.host,
              keepReleases: DEFAULT_KEEP_RELEASES,
              profile: command.profile,
            },
          });
          return outcome._tag === "Blocked"
            ? { blockers: outcome.blockers, facts }
            : { blockers: [], facts, plan: outcome.plan };
        }),
      );

/** Changes nothing: facts, blockers and, given the artifacts, the plan. */
export const probeReply = (command: ProbeCommand): ReplyEffect =>
  probeHost(command).pipe(
    Effect.flatMap((facts) => planned(command, facts)),
    Effect.map((result) => {
      const supported = result.blockers.length === 0;
      return {
        code: supported ? EXIT_OK : EXIT_UNAVAILABLE,
        human: supported
          ? supportedLine(command.host, result.facts)
          : `${command.host} cannot run a contained Maia Node:\n${blockerLines(result.blockers)}\n`,
        result: {
          blockers: result.blockers,
          command: "remote.probe",
          facts: factsSummary(result.facts),
          host: command.host,
          ...(result.plan === undefined
            ? {}
            : {
                plan: planSummary({
                  keep: DEFAULT_KEEP_RELEASES,
                  plan: result.plan,
                }),
              }),
          supported,
        },
      };
    }),
  );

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
const readySummary = (ready: ReadyReport) => ({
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

/**
 * `remote pause` and `remote resume`: set or clear one profile's kill switch,
 * or without `--profile` the machine-wide one, which stops every profile's
 * updater and every install job on this machine.
 */
export const switchReply = (
  command:
    | {
        readonly command: "pause";
        readonly profile?: string;
        readonly reason: string;
      }
    | { readonly command: "resume"; readonly profile?: string },
): Effect.Effect<Reply, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const file = yield* switchFileOf(command.profile);
    const paused = command.command === "pause";
    yield* paused ? pauseUpdates(file, command.reason) : resumeUpdates(file);
    return {
      code: EXIT_OK,
      human: switchLine(paused, file, command.profile),
      result: {
        command: `remote.${command.command}`,
        file,
        paused,
        ...(command.profile === undefined ? {} : { profile: command.profile }),
      },
    };
  });

/** The flag a switch sets or clears: the profile's, else the machine-wide one. */
const switchFileOf = (profile?: string) =>
  profile === undefined ? machinePauseFile : pauseFileOf(profile);

const switchLine = (paused: boolean, file: string, profile?: string) => {
  const whose =
    profile === undefined ? "Updates" : `Updates of profile ${profile}`;
  return paused
    ? `${whose} are paused on this machine (${file}).\n`
    : `${whose} are running again on this machine.\n`;
};

const updateLines = (report: UpdateReport): string => {
  if (report.paused)
    return "Updates are paused on this machine; nothing was checked.\n";
  const nodes = report.nodes.map(
    ({ detail, name, outcome }) =>
      `  ${name}: ${outcome}${detail === undefined ? "" : ` (${detail})`}`,
  );
  const web =
    report.web === undefined
      ? []
      : [
          `  web: ${report.web.outcome}${report.web.detail === undefined ? "" : ` (${report.web.detail})`}`,
        ];
  const header =
    report.target === undefined
      ? "Updates are held until an open repair is closed:"
      : `Channel release ${report.target}:`;
  return [header, ...nodes, ...web, ""].join("\n");
};

/**
 * The exit code of one updater tick: 70 when a Node failed, 75 when a Node was
 * busy and nothing failed, else 0. The packaged unit treats 75 as success, so
 * the timer tries again on its next tick.
 */
export const updateExitCode = (report: UpdateReport): number => {
  if (report.nodes.some(({ outcome }) => outcome === "failed")) {
    return EXIT_FAILED;
  }
  return report.nodes.some(({ outcome }) => outcome === "busy")
    ? EXIT_TEMPORARY
    : EXIT_OK;
};

/** `remote update --repaired`: closes one Node's open repair and says what it closed. */
const repairedReply = (
  config: UpdaterConfig,
  stateFile: string,
  name: string,
) =>
  Effect.gen(function* () {
    const node = config.nodes.find((candidate) => candidate.name === name);
    if (node === undefined) {
      return yield* Effect.fail(
        new RemoteInstallError({
          code: "blocked",
          message: `The updater config has no Node ${name}.`,
        }),
      );
    }
    const repair = yield* withUpdateLock(
      lockPathOf(stateFile),
      clearRepair(stateFile, node),
    );
    return {
      code: EXIT_OK,
      human: `Closed the repair of ${name}: ${repair}\nUpdates go on at the next tick.\n`,
      result: { command: "remote.update", repair, repaired: name },
    };
  });

/** `remote update`: its config, the profile whose updater files it uses, and the repair it closes. */
type UpdateCommand = {
  readonly config: string;
  readonly profile?: string;
  readonly repaired?: string;
};

/**
 * `remote update`: one tick of the updater. It exits 70 when a Node failed and
 * 75 when a Node was busy; waiting, paused and already-current Nodes exit 0.
 * The timer tries again on its next tick.
 */
export const updateReply = (
  command: UpdateCommand,
  operationsFor: typeof liveOperations = liveOperations,
): Effect.Effect<
  Reply,
  RemoteInstallError,
  FileSystem.FileSystem | LivePlatform
> =>
  Effect.gen(function* () {
    const config = yield* readUpdaterConfig(command.config);
    const profile = yield* updaterProfileOf(config, command.profile);
    yield* migrateUpdaterFiles(profile);
    const stateFile = yield* stateFileOf(profile);
    if (command.repaired !== undefined) {
      return yield* repairedReply(config, stateFile, command.repaired);
    }
    const operations = yield* operationsFor(config, command.config, {
      pauseFiles: yield* pauseFilesOf(profile),
    });
    const report = yield* withUpdateLock(
      lockPathOf(stateFile),
      runUpdate({ config, operations, stateFile }),
    );
    return {
      code: updateExitCode(report),
      human: updateLines(report),
      result: { command: "remote.update", ...report },
    };
  });

/** The sentence for a manual rollback: the release switch, and that the database stays as found. */
export const rollbackSentence = (
  host: string,
  report: Pick<RollbackReport, "from" | "readyMs" | "to"> & {
    readonly pid: number;
  },
): string =>
  `Rolled ${host} back from ${report.from} to ${report.to}; pid ${String(report.pid)} ready in ${seconds(report.readyMs)}. The database was not restored.\n`;

export const rollbackReply = (command: RemoteTarget): ReplyEffect =>
  rollbackRemoteNode(command).pipe(
    Effect.map((report) => ({
      code: EXIT_OK,
      human: rollbackSentence(command.host, {
        ...report,
        pid: report.ready.hello.status.pid,
      }),
      result: {
        command: "remote.rollback",
        from: report.from,
        host: command.host,
        ready: readySummary(report.ready),
        readyMs: report.readyMs,
        to: report.to,
      },
    })),
  );

const remainingLine = (remaining: readonly string[]): string =>
  remaining.length === 0
    ? "  Nothing Maia installed remains."
    : `  Kept (not installed by Maia, or state kept without --purge): ${remaining.join(", ")}`;

export const uninstallReply = (
  command: RemoteTarget & { readonly purge: boolean },
): ReplyEffect =>
  uninstallRemoteNode(command).pipe(
    Effect.map((report) => ({
      code: EXIT_OK,
      human: [
        `Removed the Maia install from ${command.host}:${command.rootText}:`,
        ...report.removed.map((path) => `  - ${path}`),
        remainingLine(report.remaining),
        "",
      ].join("\n"),
      result: { command: "remote.uninstall", host: command.host, ...report },
    })),
  );

export const writeReply = (
  io: RemoteCliIo,
  json: boolean,
  reply: Reply,
): number => {
  io.stdout(
    json
      ? jsonLine({ ok: reply.code === EXIT_OK, result: reply.result })
      : printable(reply.human),
  );
  return reply.code;
};

const exitCodeFor = (error: RemoteInstallError): number => {
  if (
    error.code === "blocked" ||
    error.code === "not_installed" ||
    error.code === "reboot_unsafe"
  ) {
    return EXIT_UNAVAILABLE;
  }
  return error.code === "artifacts_invalid" ? EXIT_USAGE : EXIT_TEMPORARY;
};

const failureJson = (error: RemoteInstallError, code: number): string =>
  jsonLine({
    error: {
      code: error.code,
      message: error.message,
      retryable: code === EXIT_TEMPORARY,
    },
    ok: false,
    ...(error.blockers === undefined ? {} : { blockers: error.blockers }),
    ...(error.detail === undefined ? {} : { detail: error.detail }),
    ...(error.facts === undefined ? {} : { facts: factsSummary(error.facts) }),
    ...(error.remedy === undefined ? {} : { remedy: error.remedy }),
  });

const failureText = (error: RemoteInstallError): string =>
  [
    `maia-node: ${error.message}`,
    ...(error.blockers === undefined ? [] : [blockerLines(error.blockers)]),
    ...(error.detail === undefined || error.detail === ""
      ? []
      : [error.detail]),
    ...(error.remedy === undefined ? [] : [error.remedy]),
    "",
  ].join("\n");

/** Writes the error with its blockers or diagnostics and returns the exit code. */
export const writeFailure = (
  io: RemoteCliIo,
  json: boolean,
  error: RemoteInstallError,
): number => {
  const code = exitCodeFor(error);
  io.stderr(json ? failureJson(error, code) : printable(failureText(error)));
  return code;
};

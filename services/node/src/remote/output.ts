import { Effect, type FileSystem } from "effect";

import {
  assessHost,
  type Blocker,
  DEFAULT_KEEP_RELEASES,
  type HostFacts,
  type InstallPlan,
  jsonLine,
  planInstall,
} from "./host/index.js";
import {
  machinePauseFile,
  pauseFileOf,
  pauseUpdates,
  probeHost,
  readReleaseArtifacts,
  type RemoteInstallError,
  resumeUpdates,
} from "./install/index.js";
import {
  EXIT_OK,
  EXIT_TEMPORARY,
  EXIT_UNAVAILABLE,
  EXIT_USAGE,
  printable,
  type RemoteCliIo,
  type RemoteTarget,
  type Reply,
  type ReplyEffect,
} from "./output/index.js";
import { factsSummary, planSummary } from "./registry/index.js";
export {
  type RemoteCliIo,
  type RemoteTarget,
  type Reply,
} from "./output/index.js";
export { installReply, installResult } from "./output/index.js";
export { updateExitCode, updateReply } from "./output/index.js";
export {
  rollbackReply,
  rollbackSentence,
  uninstallReply,
} from "./output/index.js";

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

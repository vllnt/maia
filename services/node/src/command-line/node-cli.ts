import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { ProtocolError } from "@maiaos/protocol";
import { Effect, type Layer } from "effect";

import {
  runDesktopNode,
  type RunDesktopNodeOptions,
} from "../application/index.js";
import { installedReleaseManifest } from "../release/index.js";
import {
  parseRemoteCommandLine,
  type RemotePlatform,
  remotePlatformLayer,
  runRemoteCommandLine,
} from "../remote/index.js";
import {
  type NodeRuntimeError,
  toProtocolError,
} from "../runtime/errors/index.js";
import type { NativeProcessHostReleaseIdentity } from "../runtime/process/resource/native-host/artifact/index.js";
import type { ServiceHost } from "../service/index.js";

import {
  argumentError,
  type DesktopArguments,
  helpGroupOf,
  isProtocolError,
  parseArguments,
  type ParsedArguments,
  type StateCheckArguments,
  validateArguments,
} from "./arguments/index.js";
import {
  createGroupHelpResult,
  createHelpResult,
  createVersionResult,
  jsonAfterGroup,
} from "./help/index.js";
import {
  EXIT_SOFTWARE,
  EXIT_TEMPORARY_FAILURE,
  type NodeCliIo,
  openErrorFile,
  reportError,
  writeErrorFile,
  writeSuccess,
} from "./output/index.js";
import {
  parseReleaseCommandLine,
  readPipedConfirmation,
  type ReleaseCommandLine,
  type ReleaseServices,
  releaseServicesLayer,
  runReleaseCommand,
} from "./release-command/index.js";
import {
  runServiceCommandLine,
  type ServiceServices,
} from "./service-command/index.js";
import { checkState } from "./state-check/index.js";

const DEFAULT_PROFILE = "default";

export type NodeCliDependencies = {
  readonly startDesktop: (
    options: RunDesktopNodeOptions,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export type RunNodeCliOptions = {
  /** The source commit a release build embeds; other builds have none. */
  readonly commit?: string;
  readonly dependencies?: NodeCliDependencies;
  readonly io: NodeCliIo;
  readonly nativeProcessHostIdentity?: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath?: string;
  /** The profile the start selected (`selectProfile`), for a command line without `--profile`. */
  readonly profile?: string;
  /** The Maia home `release` commands manage; `MAIA_HOME`, else `~/.maia`. */
  readonly releaseHome?: string;
  /** The `<os>-<arch>` `release install` checks; the running machine when absent. */
  readonly releasePlatform?: string;
  /** Files, child processes and downloads for `release`. */
  readonly releaseServices?: Layer.Layer<ReleaseServices>;
  /** Child processes, files and standard streams for `bridge` and `remote`. */
  readonly remotePlatform?: Layer.Layer<RemotePlatform>;
  readonly runtimeRootOverride?: string;
  /** The machine `service` works on; this one when absent. */
  readonly serviceHost?: ServiceHost;
  /** Files and the service manager for `service`. */
  readonly serviceServices?: Layer.Layer<ServiceServices>;
  readonly version: string;
};

const desktopRuntimeOptions = (
  parsed: DesktopArguments,
  options: RunNodeCliOptions,
): RunDesktopNodeOptions => ({
  ...(parsed.bootstrapChannel === true ? { bootstrapChannel: true } : {}),
  ...(options.commit === undefined ? {} : { commit: options.commit }),
  io: options.io,
  ...(options.nativeProcessHostIdentity === undefined
    ? {}
    : { nativeProcessHostIdentity: options.nativeProcessHostIdentity }),
  ...(options.nodeExecutablePath === undefined
    ? {}
    : { nodeExecutablePath: options.nodeExecutablePath }),
  ...((parsed.profile ?? options.profile) === undefined
    ? {}
    : { profile: parsed.profile ?? options.profile }),
  version: options.version,
  ...(options.runtimeRootOverride === undefined
    ? {}
    : { runtimeRootOverride: options.runtimeRootOverride }),
});

const runDesktop = (parsed: DesktopArguments, options: RunNodeCliOptions) => {
  const dependencies = options.dependencies ?? { startDesktop: runDesktopNode };
  return Effect.gen(function* () {
    const errorFile = yield* openErrorFile(parsed.errorFile);
    return yield* dependencies
      .startDesktop(desktopRuntimeOptions(parsed, options))
      .pipe(
        Effect.as(0),
        Effect.catch((error) => {
          const failure = toProtocolError(error);
          return writeErrorFile(errorFile, failure).pipe(
            Effect.andThen(
              Effect.sync(() =>
                reportError({
                  error: failure,
                  exitCode: error.retryable
                    ? EXIT_TEMPORARY_FAILURE
                    : EXIT_SOFTWARE,
                  io: options.io,
                  json: parsed.json,
                }),
              ),
            ),
          );
        }),
      );
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer));
};

const runStateCheck = (
  parsed: StateCheckArguments,
  options: RunNodeCliOptions,
): Effect.Effect<number> =>
  checkState({
    profile: parsed.profile ?? options.profile ?? DEFAULT_PROFILE,
    ...(options.runtimeRootOverride === undefined
      ? {}
      : { runtimeRootOverride: options.runtimeRootOverride }),
    version: options.version,
  }).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.map((result) => {
      writeSuccess(result, parsed.json, options.io);
      return 0;
    }),
    Effect.catch((error) =>
      Effect.sync(() =>
        reportError({
          error: toProtocolError(error),
          exitCode: EXIT_SOFTWARE,
          io: options.io,
          json: parsed.json,
        }),
      ),
    ),
  );

/** Where a release command works: the overrides this run carries, if any. */
const releaseLocation = (options: RunNodeCliOptions) => ({
  ...(options.releaseHome === undefined ? {} : { home: options.releaseHome }),
  ...(options.releasePlatform === undefined
    ? {}
    : { platform: options.releasePlatform }),
  ...(options.runtimeRootOverride === undefined
    ? {}
    : { runtimeRootOverride: options.runtimeRootOverride }),
});

/** A string is a usage error from the piped confirmation; anything else a release failure. */
const reportReleaseFailure = (
  error: NodeRuntimeError | string,
  parsed: ReleaseCommandLine,
  options: RunNodeCliOptions,
): number =>
  typeof error === "string"
    ? reportError({
        error: argumentError(error),
        io: options.io,
        json: parsed.json,
      })
    : reportError({
        error: toProtocolError(error),
        exitCode: error.retryable ? EXIT_TEMPORARY_FAILURE : EXIT_SOFTWARE,
        io: options.io,
        json: parsed.json,
      });

const runParsedRelease = (
  parsed: ReleaseCommandLine,
  options: RunNodeCliOptions,
): Effect.Effect<number> =>
  readPipedConfirmation(parsed).pipe(
    Effect.flatMap((confirmed) =>
      runReleaseCommand(confirmed, releaseLocation(options)),
    ),
    Effect.provide(options.releaseServices ?? releaseServicesLayer),
    Effect.map((result) => {
      writeSuccess(result, parsed.json, options.io);
      return 0;
    }),
    Effect.catch((error) =>
      Effect.sync(() => reportReleaseFailure(error, parsed, options)),
    ),
  );

const runRelease = (
  arguments_: readonly string[],
  options: RunNodeCliOptions,
): Effect.Effect<number> => {
  const parsed = parseReleaseCommandLine(arguments_);
  if (typeof parsed !== "string") return runParsedRelease(parsed, options);
  const json = arguments_.includes("--json");
  return Effect.sync(() =>
    reportError({ error: argumentError(parsed), io: options.io, json }),
  );
};

const runParsedCommand = (
  parsed: ParsedArguments,
  options: RunNodeCliOptions,
): Effect.Effect<number> => {
  if (parsed.command === "desktop") return runDesktop(parsed, options);
  if (parsed.command === "state-check") return runStateCheck(parsed, options);
  return Effect.sync(() => {
    const result =
      parsed.command === "help"
        ? createHelpResult(options.version)
        : createVersionResult(options.version, options.commit);
    writeSuccess(result, parsed.json, options.io);
    return 0;
  });
};

const runRemote = (
  arguments_: readonly string[],
  options: RunNodeCliOptions,
): Effect.Effect<number> => {
  const parsed = parseRemoteCommandLine(arguments_);
  if (typeof parsed === "string") {
    return Effect.sync(() =>
      reportError({
        error: argumentError(parsed),
        io: options.io,
        json: arguments_.includes("--json"),
      }),
    );
  }
  return runRemoteCommandLine(parsed, {
    io: options.io,
    release: installedReleaseManifest({
      ...(options.releaseHome === undefined
        ? {}
        : { home: options.releaseHome }),
      version: options.version,
    }),
    ...(options.runtimeRootOverride === undefined
      ? {}
      : { runtimeRootOverride: options.runtimeRootOverride }),
    version: options.version,
  }).pipe(Effect.provide(options.remotePlatform ?? remotePlatformLayer));
};

const runService = (
  arguments_: readonly string[],
  options: RunNodeCliOptions,
): Effect.Effect<number> =>
  runServiceCommandLine(arguments_, {
    ...(options.releaseHome === undefined ? {} : { home: options.releaseHome }),
    ...(options.serviceHost === undefined ? {} : { host: options.serviceHost }),
    io: options.io,
    ...(options.serviceServices === undefined
      ? {}
      : { services: options.serviceServices }),
    version: options.version,
  });

const runGroupHelp = (
  group: string,
  json: boolean,
  options: RunNodeCliOptions,
): Effect.Effect<number> =>
  Effect.sync(() => {
    writeSuccess(
      createGroupHelpResult(options.version, group),
      json,
      options.io,
    );
    return 0;
  });

export const runNodeCli = (
  given: readonly string[],
  options: RunNodeCliOptions,
): Effect.Effect<number> => {
  const arguments_ = jsonAfterGroup(given);
  const helpGroup = helpGroupOf(arguments_);
  if (helpGroup !== undefined)
    return runGroupHelp(helpGroup, arguments_.includes("--json"), options);
  if (arguments_[0] === "bridge" || arguments_[0] === "remote") {
    return runRemote(arguments_, options);
  }
  const usageError = (error: ProtocolError): Effect.Effect<number> =>
    Effect.sync(() =>
      reportError({
        error,
        io: options.io,
        json: arguments_.includes("--json"),
      }),
    );
  const validationError = validateArguments(arguments_);
  if (validationError !== undefined) return usageError(validationError);
  if (arguments_[0] === "release") return runRelease(arguments_, options);
  if (arguments_[0] === "service") return runService(arguments_, options);
  const parsed = parseArguments(arguments_);
  return isProtocolError(parsed)
    ? usageError(parsed)
    : runParsedCommand(parsed, options);
};

#!/usr/bin/env node

import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Config, Effect, Option } from "effect";

import { readDevelopmentCheckout } from "../application/index.js";
import { readHeadlessApprovals } from "../approval/index.js";
import {
  isInformationalCommand,
  ownProfileOption,
  refusesOwnCommandLine,
  selectProfile,
  writeInvalidProfile,
} from "../command-line/index.js";
import {
  runDesktopNode,
  type RunDesktopNodeOptions,
  runNodeCli,
} from "../index.js";
import { guardManagedStart } from "../release/index.js";
import { withConfiguredDesktopParent } from "../runtime/desktop-parent/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { readEmbeddedNativeProcessHostReleaseIdentity } from "../runtime/process/resource/native-host/artifact/index.js";
import {
  CurrentRuntimeSettings,
  withProcessSettings,
} from "../settings/index.js";

import { runCommand } from "./exit.js";

declare const MAIA_NODE_COMMIT: string | undefined;
declare const MAIA_NODE_NODE_VERSION: string;
declare const MAIA_NODE_VERSION: string;

const readEmbeddedRuntime = () => {
  if (MAIA_NODE_VERSION === "") {
    throw new TypeError("The @maiaos/node package version is invalid.");
  }
  if (MAIA_NODE_NODE_VERSION === "") {
    throw new TypeError("The @maiaos/node Node version is invalid.");
  }
  return {
    commit: typeof MAIA_NODE_COMMIT === "string" ? MAIA_NODE_COMMIT : undefined,
    nodeVersion: MAIA_NODE_NODE_VERSION,
    version: MAIA_NODE_VERSION,
  };
};

const runtime = readEmbeddedRuntime();

/** The checkout a dev launcher names, read by a build with no release commit. */
const developmentCheckout =
  runtime.commit === undefined
    ? Effect.map(readDevelopmentCheckout, (checkout) =>
        checkout === undefined ? {} : { checkout },
      )
    : Effect.succeed({});

const io = {
  stderr(text: string) {
    process.stderr.write(text);
  },
  stdout(text: string) {
    process.stdout.write(text);
  },
};

const modulePath = fileURLToPath(import.meta.url);

/**
 * Starting the Node needs this platform's process host, and no other command
 * does. A build that ships none for the platform fails closed here, with a
 * message that names the platform, while `--version`, `--help`, `bridge` and
 * `remote` keep working.
 */
const startDesktopWithProcessHost = (options: RunDesktopNodeOptions) =>
  Effect.try({
    catch: (cause) =>
      makeNodeRuntimeError(
        "transport_failed",
        cause instanceof Error ? cause.message : String(cause),
      ),
    try: readEmbeddedNativeProcessHostReleaseIdentity,
  }).pipe(
    Effect.bindTo("nativeProcessHostIdentity"),
    // Read once per start: changing the setting takes a restart (D-199).
    Effect.bind("headlessApprovals", () => readHeadlessApprovals),
    Effect.flatMap(({ headlessApprovals, nativeProcessHostIdentity }) =>
      runDesktopNode({
        ...options,
        afterProfileLock: (profile) =>
          guardManagedStart({
            modulePath,
            profile,
            running: runtime.version,
          }).pipe(Effect.provide(NodeFileSystem.layer)),
        headlessApprovals,
        nodeExecutablePath: modulePath,
        ...(nativeProcessHostIdentity === undefined
          ? {}
          : { nativeProcessHostIdentity }),
      }),
    ),
  );

/** `MAIA_PROFILE`, which stands in for `--profile`; a flag wins. */
const profileVariable = Effect.map(
  Effect.orElseSucceed(
    Config.option(Config.String("MAIA_PROFILE")),
    Option.none,
  ),
  Option.getOrUndefined,
);

/** `sysexits.h` EX_USAGE, the code of a command line the Node refuses. */
const EXIT_USAGE = 64;

if (process.versions.node === runtime.nodeVersion) {
  const arguments_ = process.argv.slice(2);
  const informational = isInformationalCommand(arguments_);
  const main = (profile: string) =>
    Effect.gen(function* () {
      const { root } = yield* CurrentRuntimeSettings;
      return yield* runNodeCli(arguments_, {
        dependencies: {
          startDesktop: (options) =>
            developmentCheckout.pipe(
              Effect.flatMap((build) =>
                startDesktopWithProcessHost({ ...options, ...build }),
              ),
              withConfiguredDesktopParent,
            ),
        },
        ...(runtime.commit === undefined ? {} : { commit: runtime.commit }),
        io,
        profile,
        ...(root === undefined ? {} : { runtimeRootOverride: root }),
        version: runtime.version,
      });
    });
  // Resolve the profile once, here: its config.toml gives the settings, and
  // the command line runs for it. A refused command line reads no config.
  const start = Effect.flatMap(profileVariable, (variable) => {
    if (refusesOwnCommandLine(arguments_)) return main("default");
    const profile = selectProfile(ownProfileOption(arguments_), variable);
    if (profile === undefined && !informational)
      return Effect.sync(() => {
        writeInvalidProfile(arguments_, io);
        return EXIT_USAGE;
      });
    return withProcessSettings(
      { informational, profile: profile ?? "default" },
      io.stderr,
    )(main(profile ?? "default"));
  });

  runCommand(start.pipe(Effect.provide(NodeFileSystem.layer)), process);
} else {
  io.stderr(
    `Maia Node requires Node ${runtime.nodeVersion}; received ${process.versions.node}.\n`,
  );
  process.exitCode = 69;
}

#!/usr/bin/env node

import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import { Cause, Effect, Exit, Runtime } from "effect";

import {
  runDesktopNode,
  type RunDesktopNodeOptions,
  runNodeCli,
} from "../index.js";
import { guardManagedStart } from "../release/index.js";
import { withConfiguredDesktopParent } from "../runtime/desktop-parent/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { readEmbeddedNativeProcessHostReleaseIdentity } from "../runtime/process/resource/native-host/artifact/index.js";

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
    nodeVersion: MAIA_NODE_NODE_VERSION,
    version: MAIA_NODE_VERSION,
  };
};

const runtime = readEmbeddedRuntime();

const io = {
  stderr(text: string) {
    process.stderr.write(text);
  },
  stdout(text: string) {
    process.stdout.write(text);
  },
};

const runtimeRootOverride =
  process.env.MAIA_NODE_TEST_MODE === "1"
    ? process.env.MAIA_NODE_TEST_RUNTIME_ROOT
    : undefined;

const portLeaseRange = process.env.MAIA_PORT_RANGE;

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
    Effect.flatMap((nativeProcessHostIdentity) =>
      runDesktopNode({
        ...options,
        afterProfileLock: (profile) =>
          guardManagedStart({
            modulePath,
            profile,
            running: runtime.version,
          }).pipe(Effect.provide(NodeFileSystem.layer)),
        ...(nativeProcessHostIdentity === undefined
          ? {}
          : {
              nativeProcessHostIdentity,
              nodeExecutablePath: modulePath,
            }),
      }),
    ),
  );

/**
 * A signal or a closed Desktop parent interrupts the main fiber and the Node
 * drains. A drain that finished is a clean stop, so it exits 0 (systemd logs
 * no failure for a restart); any other failure keeps Effect's exit code.
 */
const teardown: Runtime.Teardown = (exit, onExit) => {
  if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) {
    // runMain exits on a signal or a non-zero code; a closed Desktop parent
    // pipe is neither, so leave the process explicitly.
    onExit(0);
    process.exit(0);
  }
  Runtime.defaultTeardown(exit, onExit);
};

if (process.versions.node === runtime.nodeVersion) {
  const main = runNodeCli(process.argv.slice(2), {
    dependencies: {
      startDesktop: (options) =>
        startDesktopWithProcessHost(options).pipe(withConfiguredDesktopParent),
    },
    io,
    ...(portLeaseRange === undefined ? {} : { portLeaseRange }),
    ...(runtimeRootOverride === undefined ? {} : { runtimeRootOverride }),
    version: runtime.version,
  }).pipe(
    Effect.tap((exitCode) =>
      Effect.sync(() => {
        process.exitCode = exitCode;
      }),
    ),
  );

  NodeRuntime.runMain(main, { disableErrorReporting: true, teardown });
} else {
  io.stderr(
    `Maia Node requires Node ${runtime.nodeVersion}; received ${process.versions.node}.\n`,
  );
  process.exitCode = 69;
}

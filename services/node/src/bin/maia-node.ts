#!/usr/bin/env node

import { fileURLToPath } from "node:url";

import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import { Cause, Effect, Exit, Runtime } from "effect";

import { runDesktopNode, runNodeCli } from "../index.js";
import { withConfiguredDesktopParent } from "../runtime/desktop-parent/index.js";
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

const runtime = readEmbeddedRuntime();
if (process.versions.node === runtime.nodeVersion) {
  const nativeProcessHostIdentity =
    readEmbeddedNativeProcessHostReleaseIdentity();
  const main = runNodeCli(process.argv.slice(2), {
    dependencies: {
      startDesktop: (options) =>
        runDesktopNode(options).pipe(withConfiguredDesktopParent),
    },
    io,
    ...(nativeProcessHostIdentity === undefined
      ? {}
      : {
          nativeProcessHostIdentity,
          nodeExecutablePath: fileURLToPath(import.meta.url),
        }),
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

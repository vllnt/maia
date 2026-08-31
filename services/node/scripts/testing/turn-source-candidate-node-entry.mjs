#!/usr/bin/env node

import process from "node:process";
import { fileURLToPath } from "node:url";

import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import { Effect } from "effect";

import { runDesktopNodeWithTurnSourceCandidateTestAuthority } from "../../src/application/run-desktop-node.js";
import { runNodeCli } from "../../src/index.js";
import { readEmbeddedNativeProcessHostReleaseIdentity } from "../../src/runtime/process/resource/native-host-release-identity.js";

const io = {
  /** @param {string} text */
  stderr(text) {
    process.stderr.write(text);
  },
  /** @param {string} text */
  stdout(text) {
    process.stdout.write(text);
  },
};

const runtimeRootOverride =
  process.env.MAIA_NODE_TEST_MODE === "1"
    ? process.env.MAIA_NODE_TEST_RUNTIME_ROOT
    : undefined;
const nativeProcessHostIdentity =
  readEmbeddedNativeProcessHostReleaseIdentity();

const main = runNodeCli(process.argv.slice(2), {
  dependencies: {
    startDesktop: runDesktopNodeWithTurnSourceCandidateTestAuthority,
  },
  io,
  ...(nativeProcessHostIdentity === undefined
    ? {}
    : {
        nativeProcessHostIdentity,
        nodeExecutablePath: fileURLToPath(import.meta.url),
      }),
  ...(runtimeRootOverride === undefined ? {} : { runtimeRootOverride }),
  version: "0.0.0",
}).pipe(
  Effect.tap((exitCode) =>
    Effect.sync(() => {
      process.exitCode = exitCode;
    }),
  ),
);

NodeRuntime.runMain(main, { disableErrorReporting: true });

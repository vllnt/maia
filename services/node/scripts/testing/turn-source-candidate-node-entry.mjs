#!/usr/bin/env node

import process from "node:process";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import { Effect } from "effect";

import { runDesktopNode } from "../../src/application/run-desktop-node.js";
import { runNodeCli } from "../../src/index.js";
import { readEmbeddedNativeProcessHostReleaseIdentity } from "../../src/runtime/process/resource/native-host/artifact/release-identity.js";
import { withProcessSettings } from "../../src/settings/index.js";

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
  process.env.MAIA_TEST_MODE === "1"
    ? process.env.MAIA_NODE_TEST_RUNTIME_ROOT
    : undefined;
const nativeProcessHostIdentity =
  readEmbeddedNativeProcessHostReleaseIdentity();

// The settings wrap matches `src/bin/maia-node.ts`, so the test Node reads
// `config.toml` and the variables the tests pass, such as
// `MAIA_NODE_HEADROOM_ENABLED=false`, instead of the defaults.
const main = runNodeCli(process.argv.slice(2), {
  dependencies: {
    startDesktop: runDesktopNode,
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
  withProcessSettings(process.argv.slice(2), io.stderr, "0.0.0"),
  Effect.provide(NodeFileSystem.layer),
  Effect.tap((exitCode) =>
    Effect.sync(() => {
      process.exitCode = exitCode;
    }),
  ),
);

NodeRuntime.runMain(main, { disableErrorReporting: true });

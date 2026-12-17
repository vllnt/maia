#!/usr/bin/env node

import process from "node:process";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import { Effect } from "effect";

import { runDesktopNode } from "../../src/application/run-desktop-node.js";
import { isInformationalCommand } from "../../src/command-line/index.js";
import { runNodeCli } from "../../src/index.js";
import { readEmbeddedNativeProcessHostReleaseIdentity } from "../../src/runtime/process/resource/native-host/artifact/release-identity.js";
import {
  CurrentRuntimeSettings,
  withProcessSettings,
} from "../../src/settings/index.js";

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

const nativeProcessHostIdentity =
  readEmbeddedNativeProcessHostReleaseIdentity();

// The settings wrap matches `src/bin/maia-node.ts`, so the test Node reads
// the `config.toml` the tests write, such as `headroom_enabled = false`,
// instead of the defaults.
const main = Effect.gen(function* () {
  const { root } = yield* CurrentRuntimeSettings;
  return yield* runNodeCli(process.argv.slice(2), {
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
    ...(root === undefined ? {} : { runtimeRootOverride: root }),
    version: "0.0.0",
  });
}).pipe(
  withProcessSettings(
    { informational: isInformationalCommand(process.argv.slice(2)) },
    io.stderr,
  ),
  Effect.provide(NodeFileSystem.layer),
  Effect.tap((exitCode) =>
    Effect.sync(() => {
      process.exitCode = exitCode;
    }),
  ),
);

NodeRuntime.runMain(main, { disableErrorReporting: true });

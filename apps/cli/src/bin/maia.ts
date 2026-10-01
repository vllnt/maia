#!/usr/bin/env node

import { runMaiaBootstrap } from "../bootstrap/run.js";
import { promptLine, terminalIsInteractive } from "../command-line/prompt.js";
import { readBoundedStdin } from "../command-line/stdin.js";

declare const MAIA_CLI_NODE_VERSION: string;
declare const MAIA_CLI_VERSION: string;

const readEmbeddedRuntime = (): {
  readonly nodeVersion: string;
  readonly packageVersion: string;
} => {
  if (MAIA_CLI_VERSION === "") {
    throw new TypeError("The @maiaos/cli package version is invalid.");
  }
  if (MAIA_CLI_NODE_VERSION === "") {
    throw new TypeError("The @maiaos/cli Node version is invalid.");
  }
  return {
    nodeVersion: MAIA_CLI_NODE_VERSION,
    packageVersion: MAIA_CLI_VERSION,
  };
};

const io = {
  interactive: terminalIsInteractive(),
  prompt: promptLine,
  stderr(text: string) {
    process.stderr.write(text);
  },
  stdin(request: Parameters<typeof readBoundedStdin>[1]) {
    return readBoundedStdin(process.stdin, request);
  },
  stdout(text: string) {
    process.stdout.write(text);
  },
};

const runtime = readEmbeddedRuntime();
process.exitCode = await runMaiaBootstrap(
  {
    arguments_: process.argv.slice(2),
    currentNodeVersion: process.versions.node,
    expectedNodeVersion: runtime.nodeVersion,
    io,
    version: runtime.packageVersion,
  },
  {
    loadAgent: () => import("@maiaos/agent"),
    loadProductCli: () => import("../index.js"),
  },
);

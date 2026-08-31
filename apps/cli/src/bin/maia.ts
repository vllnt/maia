#!/usr/bin/env node

import { readBoundedStdin } from "../command-line/stdin.js";
import { runCli } from "../index.js";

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
if (process.versions.node === runtime.nodeVersion) {
  process.exitCode = await runCli(
    process.argv.slice(2),
    runtime.packageVersion,
    io,
  );
} else {
  io.stderr(
    `Maia CLI requires Node ${runtime.nodeVersion}; received ${process.versions.node}.\n`,
  );
  process.exitCode = 69;
}

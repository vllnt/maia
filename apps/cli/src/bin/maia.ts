#!/usr/bin/env node

import {
  processIo,
  runMaiaBootstrap,
  runProcessMain,
} from "../bootstrap/index.js";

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

const runtime = readEmbeddedRuntime();
runProcessMain(
  runMaiaBootstrap(
    {
      arguments_: process.argv.slice(2),
      currentNodeVersion: process.versions.node,
      expectedNodeVersion: runtime.nodeVersion,
      io: processIo(),
      version: runtime.packageVersion,
    },
    {
      loadAgent: () => import("@maiaos/agent"),
      loadProductCli: () => import("../index.js"),
    },
  ),
);

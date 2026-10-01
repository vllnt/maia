#!/usr/bin/env node

import process from "node:process";

import { readBoundedStdin } from "../../src/command-line/input/stdin.js";
import { runCli } from "../../src/index.js";

const io = {
  /** @param {string} text */
  stderr(text) {
    process.stderr.write(text);
  },
  /** @param {import("../../src/command-line/input/stdin.js").BoundedStdinRequest} request */
  stdin(request) {
    return readBoundedStdin(process.stdin, request);
  },
  /** @param {string} text */
  stdout(text) {
    process.stdout.write(text);
  },
};

process.exitCode = await runCli(process.argv.slice(2), "0.0.0", io);

// A program run through the maia CLI's process entry. It leaves a socket
// listening, writes the requested number of bytes to stdout and returns the
// requested code.
import { createServer } from "node:net";
import process from "node:process";

import * as Effect from "effect/Effect";

import { runProcessMain } from "../process.js";

const [code, stdoutBytes] = process.argv.slice(2).map(Number);

runProcessMain(
  Effect.sync(() => {
    createServer().listen(0, "127.0.0.1");
    process.stdout.write("x".repeat(stdoutBytes ?? 0));
    return code ?? 0;
  }),
);

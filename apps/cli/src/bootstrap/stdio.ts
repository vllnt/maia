import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import * as Effect from "effect/Effect";
import * as Stdio from "effect/Stdio";

import {
  type BoundedStdinRequest,
  readBoundedStdin,
} from "../command-line/input/index.js";

/** This process's standard input, read through Node's Stdio service. */
export const readStdin = (request: BoundedStdinRequest) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    return yield* readBoundedStdin(stdio.stdin, request);
  }).pipe(Effect.provide(NodeStdio.layer));

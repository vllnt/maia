#!/usr/bin/env node

import { parseArgs } from "node:util";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeDns from "@effect/platform-node-shared/NodeDns";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import {
  Cause,
  Data,
  Effect,
  Layer,
  Logger,
  Option,
  Redacted,
  Result,
  Stdio,
  Stream,
} from "effect";

import { makeGatewayFileSecretStore } from "../connection/index.js";
import {
  nodeLoopbackListener,
  nodeUpstreamTransport,
  serveModelProxy,
} from "../model-proxy/index.js";
import { gatewayKeyRef } from "../secret-store/index.js";

class UsageError extends Data.TaggedError("UsageError")<{
  readonly message: string;
}> {}

const USAGE =
  "Usage: maia-model-proxy --host <loopback IP> --port <port> --upstream <https URL> --connection <gateway Connection id> --accounts-directory <path>. The Session token is the first line of standard input.";

const OPTIONS = {
  ["accounts-directory"]: { type: "string" },
  connection: { type: "string" },
  host: { type: "string" },
  port: { type: "string" },
  upstream: { type: "string" },
} as const;

/** Every flag once, nothing else; the port a number and the upstream a URL. */
const parseArguments = (arguments_: readonly string[]) => {
  const parsed = Result.try(
    () =>
      parseArgs({ args: [...arguments_], options: OPTIONS, strict: true })
        .values,
  );
  if (Result.isFailure(parsed))
    return Result.fail(new UsageError({ message: USAGE }));
  const { connection, host, port, upstream } = parsed.success;
  const accountsDirectory = parsed.success["accounts-directory"];
  const url = Result.try(() => new URL(upstream ?? ""));
  if (
    accountsDirectory === undefined ||
    connection === undefined ||
    host === undefined ||
    !/^\d{1,5}$/u.test(port ?? "") ||
    Result.isFailure(url)
  )
    return Result.fail(new UsageError({ message: USAGE }));
  const options = { accountsDirectory, connection, host, port: Number(port) };
  return Result.succeed({ ...options, upstream: url.success });
};

/** The Session token: the first line of standard input, never an argument. */
const readSessionToken = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const line = yield* stdio.stdin.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runHead,
    Effect.map(Option.getOrElse(() => "")),
    Effect.orElseSucceed(() => ""),
  );
  const token = line.trim();
  return token === ""
    ? yield* new UsageError({ message: USAGE })
    : Redacted.make(token);
});

const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const options = yield* Effect.fromResult(parseArguments(yield* stdio.args));
  const sessionToken = yield* readSessionToken;
  const store = yield* makeGatewayFileSecretStore(options.accountsDirectory);
  const port = yield* serveModelProxy({
    keyRef: gatewayKeyRef(options.connection),
    listenHost: options.host,
    listenPort: options.port,
    secrets: store,
    sessionToken,
    upstream: options.upstream,
  });
  yield* Stream.make(`${JSON.stringify({ port })}\n`).pipe(
    Stream.encodeText,
    Stream.run(stdio.stdout()),
  );
  return yield* Effect.never;
}).pipe(
  Effect.scoped,
  Effect.provide(
    Layer.mergeAll(
      NodeCrypto.layer,
      NodeDns.layer,
      NodeFileSystem.layer,
      NodeStdio.layer,
      nodeLoopbackListener,
      nodeUpstreamTransport,
    ),
  ),
  Effect.tapCause((cause) =>
    Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError(cause),
  ),
  Effect.provideService(Logger.LogToStderr, true),
);

/** Standard output carries the ready line alone; every log goes to standard error. */
NodeRuntime.runMain(program, { disableErrorReporting: true });

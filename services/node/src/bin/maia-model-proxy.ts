#!/usr/bin/env node

import { parseArgs } from "node:util";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeDns from "@effect/platform-node-shared/NodeDns";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import { isLoopbackGatewayBaseUrl } from "@maiaos/protocol";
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
import {
  gatewayKeyRef,
  makeGatewayEnvironmentSecretStore,
  openReadOnlyProfileSecretStore,
} from "../secret-store/index.js";

class UsageError extends Data.TaggedError("UsageError")<{
  readonly message: string;
}> {}

const USAGE =
  "Usage: maia-model-proxy --host <loopback IP> --port <port> --upstream <https URL> --connection <gateway Connection id> (--accounts-directory <path> [--state-directory <path>] | --key-env <MAIA_GATEWAY_API_KEY[_SUFFIX]>) [--allow-loopback-upstream]. --allow-loopback-upstream needs a loopback gateway URL as the upstream. The Session token is the first line of standard input.";

const OPTIONS = {
  ["accounts-directory"]: { type: "string" },
  ["allow-loopback-upstream"]: { type: "boolean" },
  connection: { type: "string" },
  host: { type: "string" },
  ["key-env"]: { type: "string" },
  port: { type: "string" },
  ["state-directory"]: { type: "string" },
  upstream: { type: "string" },
} as const;

/** Where the key lives: a profile's stores, or one environment variable. */
type Custody =
  | {
      readonly accountsDirectory: string;
      readonly kind: "profile";
      readonly stateDirectory?: string;
    }
  | { readonly environment: string; readonly kind: "environment" };

/** One custody: the accounts directory, with an optional state directory, or a key variable. */
const custodyOf = (values: {
  readonly ["accounts-directory"]?: string | undefined;
  readonly ["key-env"]?: string | undefined;
  readonly ["state-directory"]?: string | undefined;
}): Custody | undefined => {
  const accountsDirectory = values["accounts-directory"];
  const environment = values["key-env"];
  const stateDirectory = values["state-directory"];
  if (environment !== undefined)
    return accountsDirectory === undefined && stateDirectory === undefined
      ? { environment, kind: "environment" }
      : undefined;
  if (accountsDirectory === undefined) return undefined;
  return stateDirectory === undefined
    ? { accountsDirectory, kind: "profile" }
    : { accountsDirectory, kind: "profile", stateDirectory };
};

/** The upstream URL; with the loopback flag, a loopback gateway URL and nothing else. */
const upstreamOf = (value: string, allowLoopbackUpstream: boolean) =>
  URL.canParse(value) &&
  (!allowLoopbackUpstream || isLoopbackGatewayBaseUrl(value))
    ? new URL(value)
    : undefined;

/**
 * Every flag once, nothing else; the port a number, the upstream a URL, one
 * custody, and a loopback upstream when the flag admits it.
 */
const parseArguments = (arguments_: readonly string[]) => {
  const parsed = Result.try(
    () =>
      parseArgs({ args: [...arguments_], options: OPTIONS, strict: true })
        .values,
  );
  if (Result.isFailure(parsed))
    return Result.fail(new UsageError({ message: USAGE }));
  const { connection, host, port, upstream } = parsed.success;
  const allowLoopbackUpstream =
    parsed.success["allow-loopback-upstream"] === true;
  const custody = custodyOf(parsed.success);
  const url = upstreamOf(upstream ?? "", allowLoopbackUpstream);
  if (
    custody === undefined ||
    connection === undefined ||
    host === undefined ||
    !/^\d{1,5}$/u.test(port ?? "") ||
    url === undefined
  )
    return Result.fail(new UsageError({ message: USAGE }));
  const options = { allowLoopbackUpstream, connection, custody, host };
  return Result.succeed({ ...options, port: Number(port), upstream: url });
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

/** The Connection's key store, opened for reads; it fails closed before the proxy listens. */
const openStore = (custody: Custody, connection: string) => {
  if (custody.kind === "environment")
    return makeGatewayEnvironmentSecretStore(connection, custody.environment);
  const { accountsDirectory, stateDirectory } = custody;
  return makeGatewayFileSecretStore(accountsDirectory).pipe(
    Effect.flatMap((local) =>
      stateDirectory === undefined
        ? Effect.succeed(local)
        : openReadOnlyProfileSecretStore({
            local,
            platform: process.platform,
            stateDirectory,
          }),
    ),
  );
};

const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const options = yield* Effect.fromResult(parseArguments(yield* stdio.args));
  const sessionToken = yield* readSessionToken;
  const store = yield* openStore(options.custody, options.connection);
  const port = yield* serveModelProxy({
    allowLoopbackUpstream: options.allowLoopbackUpstream,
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
      NodeChildProcessSpawner.layer.pipe(
        Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
      ),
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

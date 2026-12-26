import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted, Schema, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ChildProcess from "effect/process/ChildProcess";

import { makeGatewayFileSecretStore } from "../connection/index.js";
import { gatewayKeyRef } from "../secret-store/index.js";
import {
  type FakeGateway,
  startFakeGateway,
} from "../testing/network/index.js";

const BIN = new URL("../../dist/bin/maia-model-proxy.mjs", import.meta.url)
  .pathname;
/** Credential-shaped values built from plainly fake parts. */
const TOKEN = ["fake", "session", "token"].join("-");
const KEY = ["fake", "gateway", "key", "0123456789"].join("-");
const CONNECTION = "conn_fake";
const VARIABLE = "MAIA_GATEWAY_API_KEY_TEST";
const STORE_ID = "store_0123456789abcdef";
const MARKER_FILE = "secret-store.json";
const platform = Layer.mergeAll(
  FetchHttpClient.layer,
  NodeCrypto.layer,
  NodeFileSystem.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);
const decodeReady = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ port: Schema.Number })),
);
const text = (value: string) => new TextEncoder().encode(value);

const run = (
  arguments_: readonly string[],
  environment: Readonly<Record<string, string>> = {},
) =>
  ChildProcess.make(process.execPath, [BIN, ...arguments_], {
    env: environment,
    extendEnv: false,
    forceKillAfter: "1 second",
    stderr: "pipe",
    stdin: Stream.make(text(`${TOKEN}\n`)),
    stdout: "pipe",
  });

const start = (host: string) =>
  run([
    "--host",
    host,
    "--port",
    "0",
    "--upstream",
    "https://api.example.com/v1",
    "--connection",
    CONNECTION,
    "--accounts-directory",
    "/nonexistent",
  ]);

const firstLine = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runHead,
    Effect.map(Option.getOrElse(() => "")),
  );

/** The repository's loopback test gateway, closed with the test's scope. */
const loopbackGateway = Effect.acquireRelease(
  Effect.promise(() => startFakeGateway()),
  (gateway) => Effect.promise(() => gateway.close()),
);

/** Each request the gateway received, as its path and bearer token. */
const seen = (gateway: FakeGateway) =>
  gateway.requests.map(
    ({ authorization, path }) => `${path} ${authorization ?? ""}`,
  );

/** Starts the proxy, sends one authorized request, and answers its status and body. */
const proxied = (
  arguments_: readonly string[],
  environment: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    const proxy = yield* run(
      [
        "--host",
        "127.0.0.1",
        "--port",
        "0",
        "--connection",
        CONNECTION,
        ...arguments_,
      ],
      environment,
    );
    const { port } = yield* firstLine(proxy.stdout).pipe(
      Effect.flatMap(decodeReady),
      Effect.timeout("20 seconds"),
    );
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(
        `http://127.0.0.1:${String(port)}/v1/messages`,
      ).pipe(HttpClientRequest.bearerToken(TOKEN)),
    );
    return { body: yield* response.text, status: response.status };
  }).pipe(Effect.scoped);

/** Runs the proxy to its exit, as a refusal before listening does. */
const refusal = (
  arguments_: readonly string[],
  environment: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    const proxy = yield* run(arguments_, environment);
    const [code, stdout, stderr] = yield* Effect.all(
      [
        proxy.exitCode,
        firstLine(proxy.stdout),
        proxy.stderr.pipe(Stream.decodeText(), Stream.mkString),
      ],
      { concurrency: "unbounded" },
    );
    return { code: Number(code), stderr, stdout };
  }).pipe(Effect.scoped);

const temporary = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-model-proxy-"))),
  (root) => Effect.promise(() => rm(root, { force: true, recursive: true })),
);

describe("the built maia-model-proxy", () => {
  it.effect(
    "listens on loopback, answers 401 without the Session token and fails closed without a key",
    () =>
      Effect.gen(function* () {
        const proxy = yield* start("127.0.0.1");
        const { port } = yield* firstLine(proxy.stdout).pipe(
          Effect.flatMap(decodeReady),
          Effect.timeout("20 seconds"),
        );
        const client = yield* HttpClient.HttpClient;
        const url = `http://127.0.0.1:${String(port)}/chat/completions`;
        const anonymous = yield* client.execute(HttpClientRequest.post(url));
        const keyless = yield* client.execute(
          HttpClientRequest.post(url).pipe(
            HttpClientRequest.bearerToken(TOKEN),
          ),
        );

        expect(anonymous.status).toBe(401);
        expect(keyless.status).toBe(502);
        expect(yield* keyless.text).toBe('{"error":"key_unavailable"}');
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.effect(
    "refuses a wildcard bind before it listens",
    () =>
      Effect.gen(function* () {
        const proxy = yield* start("0.0.0.0");
        const [code, stdout, stderr] = yield* Effect.all(
          [
            proxy.exitCode,
            firstLine(proxy.stdout),
            proxy.stderr.pipe(Stream.decodeText(), Stream.mkString),
          ],
          { concurrency: "unbounded" },
        );

        expect(Number(code)).not.toBe(0);
        expect(stdout).toBe("");
        expect(stderr).toContain("non_loopback_bind");
        expect(stderr).not.toContain(TOKEN);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.effect(
    "forwards to a loopback gateway with a profile's key file, reading the profile alone",
    () =>
      Effect.gen(function* () {
        const root = yield* temporary;
        const accounts = join(root, "accounts");
        const state = join(root, "state");
        yield* Effect.promise(() =>
          mkdir(join(accounts, CONNECTION), { mode: 0o700, recursive: true }),
        );
        const files = yield* makeGatewayFileSecretStore(accounts);
        yield* files.put(gatewayKeyRef(CONNECTION), Redacted.make(KEY));
        const gateway = yield* loopbackGateway;

        const served = yield* proxied([
          "--accounts-directory",
          accounts,
          "--state-directory",
          state,
          "--upstream",
          gateway.baseUrl,
          "--allow-loopback-upstream",
        ]);

        expect(served.status).toBe(200);
        expect(served.body).toContain("gateway");
        expect(seen(gateway)).toEqual([`/v1/messages Bearer ${KEY}`]);
        expect(yield* Effect.promise(() => readdir(root))).toEqual([
          "accounts",
        ]);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.effect(
    "reads an environment-referenced key on each request and fails closed when it is unset",
    () =>
      Effect.gen(function* () {
        const gateway = yield* loopbackGateway;
        const flags = [
          "--key-env",
          VARIABLE,
          "--upstream",
          gateway.baseUrl,
          "--allow-loopback-upstream",
        ];

        const served = yield* proxied(flags, { [VARIABLE]: KEY });
        const unset = yield* proxied(flags);

        expect(served.status).toBe(200);
        expect(seen(gateway)).toEqual([`/v1/messages Bearer ${KEY}`]);
        expect(unset).toEqual({
          body: '{"error":"key_unavailable"}',
          status: 502,
        });
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  );

  it.effect(
    "refuses mixed or missing custody, an unreserved variable and an unadmitted upstream before it listens",
    () =>
      Effect.gen(function* () {
        const root = yield* temporary;
        const foreign =
          process.platform === "darwin"
            ? {
                backend: "systemd-creds",
                directory: join(root, "secret-store"),
                storeId: STORE_ID,
                version: 1,
              }
            : {
                backend: "keychain",
                keychainPath: join(root, "maia-test.keychain-db"),
                storeId: STORE_ID,
                version: 1,
              };
        yield* Effect.promise(() =>
          writeFile(join(root, MARKER_FILE), JSON.stringify(foreign), {
            mode: 0o600,
          }),
        );
        const written = yield* Effect.promise(() =>
          readFile(join(root, MARKER_FILE), "utf8"),
        );
        const base = ["--host", "127.0.0.1", "--port", "0"];
        const remote = ["--upstream", "https://api.example.com"];
        const local = ["--upstream", "http://127.0.0.1:9"];
        const cases = [
          [...base, ...remote, "--connection", CONNECTION],
          [
            ...base,
            ...remote,
            "--connection",
            CONNECTION,
            "--key-env",
            VARIABLE,
            "--accounts-directory",
            root,
          ],
          [
            ...base,
            ...remote,
            "--connection",
            CONNECTION,
            "--state-directory",
            root,
          ],
          [
            ...base,
            ...remote,
            "--connection",
            CONNECTION,
            "--key-env",
            "AWS_SECRET_ACCESS_KEY",
          ],
          [
            ...base,
            ...remote,
            "--connection",
            CONNECTION,
            "--key-env",
            VARIABLE,
            "--allow-loopback-upstream",
          ],
          [
            ...base,
            ...local,
            "--connection",
            CONNECTION,
            "--key-env",
            VARIABLE,
          ],
          [
            ...base,
            ...remote,
            "--connection",
            CONNECTION,
            "--accounts-directory",
            join(root, "accounts"),
            "--state-directory",
            root,
          ],
        ];

        const refused = yield* Effect.forEach(cases, (flags) =>
          refusal(flags, { [VARIABLE]: KEY }),
        );

        expect(refused.map(({ code }) => code !== 0)).toEqual(
          cases.map(() => true),
        );
        expect(refused.map(({ stdout }) => stdout)).toEqual(
          cases.map(() => ""),
        );
        expect(
          refused.filter(
            ({ stderr }) => stderr.includes(TOKEN) || stderr.includes(KEY),
          ),
        ).toEqual([]);
        expect(refused[5]?.stderr).toContain("invalid_upstream");
        expect(refused[6]?.stderr).toContain("which this host is not");
        expect(yield* Effect.promise(() => readdir(root))).toEqual([
          MARKER_FILE,
        ]);
        expect(
          yield* Effect.promise(() =>
            readFile(join(root, MARKER_FILE), "utf8"),
          ),
        ).toBe(written);
      }).pipe(Effect.scoped, Effect.provide(platform)),
    60_000,
  );
});

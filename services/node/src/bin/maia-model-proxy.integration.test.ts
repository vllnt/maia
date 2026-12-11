import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ChildProcess from "effect/process/ChildProcess";

const BIN = new URL("../../dist/bin/maia-model-proxy.mjs", import.meta.url)
  .pathname;
const TOKEN = ["fake", "session", "token"].join("-");
const platform = Layer.mergeAll(
  FetchHttpClient.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);
const decodeReady = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ port: Schema.Number })),
);

const start = (host: string) =>
  ChildProcess.make(
    process.execPath,
    [
      BIN,
      "--host",
      host,
      "--port",
      "0",
      "--upstream",
      "https://api.example.com/v1",
      "--connection",
      "conn_fake",
      "--accounts-directory",
      "/nonexistent",
    ],
    {
      forceKillAfter: "1 second",
      stderr: "pipe",
      stdin: Stream.make(new TextEncoder().encode(`${TOKEN}\n`)),
      stdout: "pipe",
    },
  );

const firstLine = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runHead,
    Effect.map(Option.getOrElse(() => "")),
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
});

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import {
  Effect,
  FileSystem,
  Layer,
  Redacted,
  Ref,
  Sink,
  Stdio,
  Stream,
} from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { expect } from "vitest";

import { ModelProxy, ProviderKey, ProxyError } from "./proxy.js";

const fakeKey = ["test", "key", "not", "real"].join("-");
const baseUrl = "https://provider.example.com/v1";
const request = {
  messages: [{ content: "hi", role: "user" as const }],
  model: "m",
};

type Seen = { readonly authorization: string; readonly url: string };

/** A provider that records each request and answers 200 with a fixed body. */
const provider = (seen: Ref.Ref<readonly Seen[]>) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((outgoing, url) =>
      Ref.update(seen, (all) => [
        ...all,
        {
          authorization: outgoing.headers.authorization ?? "",
          url: url.toString(),
        },
      ]).pipe(
        Effect.as(
          HttpClientResponse.fromWeb(
            outgoing,
            new Response('{"ok":true}', { status: 200 }),
          ),
        ),
      ),
    ),
  );

/** Standard input holding `input`, standard output appended to `written`. */
const stdio = (input: string, written: Ref.Ref<string>) =>
  Stdio.layerTest({
    stdin: Stream.make(new TextEncoder().encode(input)),
    stdout: () =>
      Sink.forEach((chunk: string | Uint8Array) =>
        Ref.update(
          written,
          (all) =>
            all +
            (typeof chunk === "string"
              ? chunk
              : new TextDecoder().decode(chunk)),
        ),
      ),
  });

const proxyWith = (input: string) =>
  Effect.gen(function* () {
    const seen = yield* Ref.make<readonly Seen[]>([]);
    const written = yield* Ref.make("");
    const key = Layer.succeed(
      ProviderKey,
      ProviderKey.of({ apiKey: Redacted.make(fakeKey), baseUrl }),
    );
    const proxy = yield* ModelProxy.pipe(
      Effect.provide(
        ModelProxy.layer.pipe(
          Layer.provide([provider(seen), key, stdio(input, written)]),
        ),
      ),
    );
    return { proxy, seen, written };
  });

it.effect("forwards a chat request with the held key as bearer token", () =>
  Effect.gen(function* () {
    const { proxy, seen } = yield* proxyWith("");
    const answer = yield* proxy.forward(request);
    expect(answer).toStrictEqual({ body: '{"ok":true}', status: 200 });
    expect(yield* Ref.get(seen)).toStrictEqual([
      {
        authorization: `Bearer ${fakeKey}`,
        url: `${baseUrl}/chat/completions`,
      },
    ]);
  }),
);

it.effect("answers each input line and never writes the key", () =>
  Effect.gen(function* () {
    const input = `${JSON.stringify(request)}\nnot json\n`;
    const { proxy, written } = yield* proxyWith(input);
    yield* proxy.serve;
    const output = yield* Ref.get(written);
    expect(output.split("\n")).toStrictEqual([
      JSON.stringify({ body: '{"ok":true}', status: 200 }),
      JSON.stringify({ error: "request_invalid" }),
      "",
    ]);
    expect(output).not.toContain(fakeKey);
  }),
);

it.effect("reads the key from the file the first argument names", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* fileSystem.makeTempFileScoped();
    yield* fileSystem.writeFileString(
      path,
      JSON.stringify({ apiKey: fakeKey, baseUrl: `${baseUrl}/` }),
    );
    const settings = yield* ProviderKey.pipe(
      Effect.provide(
        ProviderKey.layerFile.pipe(
          Layer.provide(Stdio.layerTest({ args: Effect.succeed([path]) })),
        ),
      ),
    );
    expect(Redacted.value(settings.apiKey)).toBe(fakeKey);
    expect(settings.baseUrl).toBe(baseUrl);
    expect(String(settings.apiKey)).not.toContain(fakeKey);
    const missing = yield* ProviderKey.pipe(
      Effect.provide(
        ProviderKey.layerFile.pipe(
          Layer.provide(
            Stdio.layerTest({ args: Effect.succeed([`${path}.none`]) }),
          ),
        ),
      ),
      Effect.flip,
    );
    expect(missing).toStrictEqual(new ProxyError({ reason: "config_invalid" }));
  }).pipe(Effect.provide(NodeFileSystem.layer), Effect.scoped),
);

it.effect("refuses a configuration file with an empty key", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* fileSystem.makeTempFileScoped();
    yield* fileSystem.writeFileString(
      path,
      JSON.stringify({ apiKey: "", baseUrl }),
    );
    const refused = yield* ProviderKey.pipe(
      Effect.provide(
        ProviderKey.layerFile.pipe(
          Layer.provide(Stdio.layerTest({ args: Effect.succeed([path]) })),
        ),
      ),
      Effect.flip,
    );
    expect(refused).toStrictEqual(new ProxyError({ reason: "config_invalid" }));
  }).pipe(Effect.provide(NodeFileSystem.layer), Effect.scoped),
);

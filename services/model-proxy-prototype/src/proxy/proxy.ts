import {
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Redacted,
  Schema,
  Stdio,
  Stream,
} from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

/**
 * The proxy's configuration file: the provider's base URL and its key, which
 * may not be empty. The proxy keeps the key as a Redacted value, which
 * reaches the provider's Authorization header and nothing else.
 */
const configSchema = Schema.Struct({
  apiKey: Schema.NonEmptyString,
  baseUrl: Schema.NonEmptyString,
});
const decodeConfig = Schema.decodeUnknownEffect(
  Schema.fromJsonString(configSchema),
);

/**
 * The one request shape the prototype forwards: an OpenAI-compatible chat
 * completion, one JSON object per line on standard input.
 */
export const chatRequestSchema = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      content: Schema.String,
      role: Schema.Literals(["assistant", "system", "user"]),
    }),
  ),
  model: Schema.String,
});
export type ChatRequest = typeof chatRequestSchema.Type;
const decodeChatRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(chatRequestSchema),
);

export class ProxyError extends Data.TaggedError("ProxyError")<{
  readonly reason: "config_invalid" | "request_invalid" | "upstream_failed";
}> {}

export type ProviderSettings = {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string;
};

/** The provider key and URL, read once from the configuration file. */
export class ProviderKey extends Context.Service<
  ProviderKey,
  ProviderSettings
>()("@maiaos/model-proxy-prototype/proxy/ProviderKey") {
  /** Reads the file the first command-line argument names. */
  static readonly layerFile = Layer.effect(
    ProviderKey,
    Effect.gen(function* () {
      const [path] = yield* (yield* Stdio.Stdio).args;
      const fileSystem = yield* FileSystem.FileSystem;
      const text = yield* fileSystem.readFileString(path ?? "");
      const config = yield* decodeConfig(text);
      return ProviderKey.of({
        apiKey: Redacted.make(config.apiKey),
        baseUrl: config.baseUrl.replace(/\/+$/u, ""),
      });
    }).pipe(
      Effect.mapError(() => new ProxyError({ reason: "config_invalid" })),
    ),
  );
}

export type Forwarded = { readonly body: string; readonly status: number };

const forwardWith =
  (client: HttpClient.HttpClient, settings: ProviderSettings) =>
  (request: ChatRequest): Effect.Effect<Forwarded, ProxyError> =>
    HttpClientRequest.post(`${settings.baseUrl}/chat/completions`).pipe(
      HttpClientRequest.bearerToken(settings.apiKey),
      HttpClientRequest.bodyJsonUnsafe(request),
      client.execute,
      Effect.flatMap((response) =>
        response.text.pipe(
          Effect.map((body) => ({ body, status: response.status })),
        ),
      ),
      Effect.mapError(() => new ProxyError({ reason: "upstream_failed" })),
    );

/** One forwarded request per input line; each answer is one output line. */
const serveWith = (
  forward: (request: ChatRequest) => Effect.Effect<Forwarded, ProxyError>,
  stdio: Stdio.Stdio,
): Effect.Effect<void> =>
  stdio.stdin.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.mapEffect((line) =>
      decodeChatRequest(line).pipe(
        Effect.mapError(() => new ProxyError({ reason: "request_invalid" })),
        Effect.flatMap(forward),
        Effect.map((answer) => JSON.stringify(answer)),
        Effect.catch((error) =>
          Effect.succeed(JSON.stringify({ error: error.reason })),
        ),
      ),
    ),
    Stream.map((line) => `${line}\n`),
    Stream.run(stdio.stdout()),
    Effect.ignore,
  );

const makeModelProxy = Effect.gen(function* () {
  const forward = forwardWith(yield* HttpClient.HttpClient, yield* ProviderKey);
  const stdio = yield* Stdio.Stdio;
  return { forward, serve: serveWith(forward, stdio) } as const;
});

/** The model proxy: holds the provider key and forwards one request shape. */
export class ModelProxy extends Context.Service<
  ModelProxy,
  {
    readonly forward: (
      request: ChatRequest,
    ) => Effect.Effect<Forwarded, ProxyError>;
    readonly serve: Effect.Effect<void>;
  }
>()("@maiaos/model-proxy-prototype/proxy/ModelProxy") {
  static readonly layer = Layer.effect(
    ModelProxy,
    makeModelProxy.pipe(Effect.map(ModelProxy.of)),
  );
}

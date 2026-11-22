import {
  connectionModelDisplayNameSchema,
  connectionModelIdSchema,
  type ConnectionModelsListResult,
  connectionModelsListResultSchema,
  MAX_CONNECTION_MODELS,
} from "@maiaos/protocol";
import { Effect, Layer, Redacted, Schema, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
  type NodeRuntimeErrorCode,
} from "../../runtime/errors/index.js";
import { withTrustAdvice } from "../../settings/index.js";

/** A bounded read: one request, at most 1 MiB, within ten seconds. */
const MAXIMUM_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_DEADLINE = "10 seconds";

export type GatewayModelsInput = {
  readonly baseUrl: string;
  readonly connectionId: string;
  readonly key: Redacted.Redacted;
};

/** Lists a gateway's models; the key goes to the request headers and nowhere else. */
export type GatewayModelsService = {
  readonly list: (
    input: GatewayModelsInput,
  ) => Effect.Effect<ConnectionModelsListResult, NodeRuntimeError>;
};

const listSchema = Schema.Struct({
  data: Schema.Array(Schema.Unknown),
  ["has_more"]: Schema.optional(Schema.Unknown),
});
const entrySchema = Schema.Struct({
  ["display_name"]: Schema.optional(Schema.String),
  id: Schema.String,
  type: Schema.optional(Schema.String),
});
const decodeList = Schema.decodeUnknownEffect(
  Schema.fromJsonString(listSchema),
);
const decodeEntry = Schema.decodeUnknownOption(entrySchema);

const failure = (
  message: string,
  code: NodeRuntimeErrorCode = "transport_failed",
): NodeRuntimeError =>
  makeNodeRuntimeError(code, message, code === "transport_failed");

const statusFailure = (status: number): NodeRuntimeError =>
  status === 401 || status === 403
    ? failure("The gateway refused the API key.", "authentication_failed")
    : failure(
        `The gateway answered the model list with HTTP ${String(status)}.`,
      );

type Entry = typeof entrySchema.Type;

/** Entries with a usable, first-seen model id, in the gateway's order. */
const usableEntries = (data: readonly unknown[]): readonly Entry[] => {
  const seen = new Set<string>();
  return data.flatMap((item) => {
    const entry = decodeEntry(item);
    if (
      entry._tag === "None" ||
      seen.has(entry.value.id) ||
      !connectionModelIdSchema.safeParse(entry.value.id).success
    )
      return [];
    seen.add(entry.value.id);
    return [entry.value];
  });
};

/** A display name the result schema accepts; Maia drops any other one. */
const displayName = (entry: Entry) => {
  const name = entry.display_name;
  return name !== undefined &&
    connectionModelDisplayNameSchema.safeParse(name).success
    ? { displayName: name }
    : {};
};

/**
 * The OpenAI and Anthropic list forms both carry `data[].id`; Anthropic adds
 * `type: "model"`, `display_name` and `has_more`; Maia reads the first page
 * and reports another page as `truncated`.
 */
const project = (
  connectionId: string,
  body: typeof listSchema.Type,
): ConnectionModelsListResult => {
  const usable = usableEntries(body.data);
  const anthropic =
    body.has_more !== undefined ||
    usable.some((entry) => entry.type === "model");
  return connectionModelsListResultSchema.parse({
    connectionId,
    format: anthropic ? "anthropic" : "openai",
    method: "connection.models.list",
    models: usable
      .slice(0, MAX_CONNECTION_MODELS)
      .map((entry) => ({ ...displayName(entry), id: entry.id })),
    omitted: body.data.length - usable.length,
    truncated: usable.length > MAX_CONNECTION_MODELS || body.has_more === true,
  });
};

type Received = {
  readonly bytes: number;
  readonly chunks: readonly Uint8Array[];
};

/** Stops reading, and fails, at the first byte past the bound. */
const boundedText = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(
    Stream.mapError(() => failure("The gateway model list could not be read.")),
    Stream.runFoldEffect(
      (): Received => ({ bytes: 0, chunks: [] }),
      (state, chunk) => {
        const bytes = state.bytes + chunk.byteLength;
        return bytes > MAXIMUM_RESPONSE_BYTES
          ? Effect.fail(
              failure(
                "The gateway model list is too large.",
                "frame_too_large",
              ),
            )
          : Effect.succeed({ bytes, chunks: [...state.chunks, chunk] });
      },
    ),
    Effect.map((state) => Buffer.concat(state.chunks).toString("utf8")),
  );

const request = (input: GatewayModelsInput) =>
  HttpClientRequest.get(`${input.baseUrl}/v1/models`, {
    acceptJson: true,
    headers: {
      ["anthropic-version"]: "2023-06-01",
      ["authorization"]: `Bearer ${Redacted.value(input.key)}`,
      ["x-api-key"]: Redacted.value(input.key),
    },
  });

const decodeBody = (text: string) =>
  decodeList(text).pipe(
    Effect.mapError(() =>
      failure("The gateway returned an invalid model list.", "frame_invalid"),
    ),
  );

const tooSlow = () =>
  Effect.fail(
    failure(
      "The gateway did not list its models in time.",
      "deadline_exceeded",
    ),
  );

const listWith =
  (client: HttpClient.HttpClient) => (input: GatewayModelsInput) =>
    client.execute(request(input)).pipe(
      Effect.mapError((cause) =>
        failure(withTrustAdvice("The gateway could not be reached.", cause)),
      ),
      Effect.filterOrElse(
        (response) => response.status >= 200 && response.status < 300,
        (response) => Effect.fail(statusFailure(response.status)),
      ),
      Effect.flatMap((response) => boundedText(response.stream)),
      Effect.flatMap(decodeBody),
      Effect.map((body) => project(input.connectionId, body)),
      Effect.timeoutOrElse({ duration: REQUEST_DEADLINE, orElse: tooSlow }),
      Effect.scoped,
    );

/**
 * The platform `fetch` with redirects refused, so the key never follows a
 * redirect to another origin, and with HTTP tracing off for these requests.
 */
export const gatewayHttpClientLayer: Layer.Layer<HttpClient.HttpClient> =
  FetchHttpClient.layer.pipe(
    Layer.provide(
      Layer.succeed(FetchHttpClient.RequestInit, { redirect: "error" }),
    ),
  );

export const makeGatewayModelsService = Effect.fn("GatewayModels.make")(
  function* () {
    const client = yield* HttpClient.HttpClient;
    const list = listWith(client);
    const service: GatewayModelsService = {
      list: (input) =>
        list(input).pipe(
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        ),
    };
    return service;
  },
);

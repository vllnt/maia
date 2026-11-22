import type { InstallableChannel } from "@maiaos/protocol";
import {
  Config,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  type Scope,
  Stream,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { withTrustAdvice } from "../settings/index.js";

import { quoted, refuse } from "./layout.js";

const REPOSITORY = "vllnt/maia";
const GITHUB_API = "https://api.github.com";
const NPM_REGISTRY = "https://registry.npmjs.org";
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_ASSET_BYTES = 256 * 1024 * 1024;
const REQUEST_DEADLINE = "5 minutes";

/** Where releases come from: npm names the version, a GitHub release holds its files. */
export class ReleaseSource extends Context.Service<
  ReleaseSource,
  {
    /** One asset of a release, as bytes; the caller checks it against the release's digests. */
    readonly fetchAsset: (
      version: string,
      name: string,
    ) => Effect.Effect<Uint8Array, NodeRuntimeError>;
    /** The exact version a channel's npm dist-tag names now. */
    readonly resolveChannel: (
      channel: InstallableChannel,
    ) => Effect.Effect<string, NodeRuntimeError>;
  }
>()("@maiaos/node/release/ReleaseSource") {}

const distributionTagsSchema = Schema.Record(Schema.String, Schema.String);
const releaseSchema = Schema.Struct({
  assets: Schema.Array(
    Schema.Struct({ name: Schema.String, url: Schema.String }),
  ),
});
const decodeDistributionTags = Schema.decodeUnknownEffect(
  Schema.fromJsonString(distributionTagsSchema),
);
const decodeRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(releaseSchema),
);

const unreachable = (what: string, cause?: unknown): NodeRuntimeError =>
  makeNodeRuntimeError(
    "release_failed",
    withTrustAdvice(`Could not fetch ${what}.`, cause),
  );

type Received = {
  readonly bytes: number;
  readonly chunks: readonly Uint8Array[];
};

const readBounded = (
  response: HttpClientResponse.HttpClientResponse,
  limit: number,
  what: string,
) =>
  response.stream.pipe(
    Stream.mapError(() => unreachable(what)),
    Stream.runFoldEffect(
      (): Received => ({ bytes: 0, chunks: [] }),
      (state, chunk) =>
        state.bytes + chunk.byteLength > limit
          ? Effect.fail(
              makeNodeRuntimeError(
                "release_failed",
                `${what} is larger than ${String(limit)} bytes.`,
              ),
            )
          : Effect.succeed({
              bytes: state.bytes + chunk.byteLength,
              chunks: [...state.chunks, chunk],
            }),
    ),
    Effect.map(({ chunks }) => Buffer.concat(chunks)),
  );

const statusFailure = (status: number, what: string): NodeRuntimeError =>
  status === 401 || status === 403 || status === 404
    ? makeNodeRuntimeError(
        "release_failed",
        `${what} was refused (status ${String(status)}). The release files of a private repository need GH_TOKEN set to a token that can read ${REPOSITORY}.`,
      )
    : makeNodeRuntimeError(
        "release_failed",
        `${what} failed (status ${String(status)}).`,
      );

type FetchBytes = (
  request: HttpClientRequest.HttpClientRequest,
  limit: number,
  what: string,
) => Effect.Effect<Buffer, NodeRuntimeError>;

type Execute = (
  request: HttpClientRequest.HttpClientRequest,
  what: string,
) => Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  NodeRuntimeError,
  Scope.Scope
>;

type Transport = {
  readonly fetchBytes: FetchBytes;
  readonly headers: Readonly<Record<string, string>>;
};

const send =
  (client: HttpClient.HttpClient): Execute =>
  (request, what) =>
    client
      .execute(request)
      .pipe(Effect.mapError((cause) => unreachable(what, cause)));

const bytesFetcher =
  (execute: Execute): FetchBytes =>
  (request, limit, what) =>
    execute(request, what).pipe(
      Effect.filterOrElse(
        (response) => response.status >= 200 && response.status < 300,
        (response) => Effect.fail(statusFailure(response.status, what)),
      ),
      Effect.flatMap((response) => readBounded(response, limit, what)),
      Effect.timeoutOrElse({
        duration: REQUEST_DEADLINE,
        orElse: () => Effect.fail(unreachable(what)),
      }),
      Effect.scoped,
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    );

/** A size-bounded read of one public URL; it sends no credential. */
export const publicBytesFetcher = (client: HttpClient.HttpClient): FetchBytes =>
  bytesFetcher(send(client));

const githubHeaders = (token: Option.Option<Redacted.Redacted>) => ({
  ...Option.match(token, {
    onNone: () => ({}),
    onSome: (secret) => ({ authorization: `Bearer ${Redacted.value(secret)}` }),
  }),
  ["user-agent"]: "maia-node",
  ["x-github-api-version"]: "2022-11-28",
});

const ASSET_URL_PREFIX = `${GITHUB_API}/repos/${REPOSITORY}/releases/assets/`;

/**
 * The hosts GitHub serves a release file from after the asset endpoint
 * redirects. A redirect to any other host stops the download.
 */
const DOWNLOAD_HOSTS: ReadonlySet<string> = new Set([
  "github-releases.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

const DOWNLOAD_HEADERS = {
  accept: "application/octet-stream",
  ["user-agent"]: "maia-node",
};

/** The asset endpoint of this repository and a number, with nothing before or after. */
const isAssetUrl = (url: string): boolean =>
  url.startsWith(ASSET_URL_PREFIX) &&
  /^[0-9]+$/u.test(url.slice(ASSET_URL_PREFIX.length));

/**
 * A redirect target on a download host over HTTPS, with no credentials and no
 * port but the default. The URL parser drops an explicit `:443`, so the
 * request goes to the address without it.
 */
const trustedDownload = (location: string): Option.Option<string> =>
  URL.canParse(location)
    ? Option.some(new URL(location)).pipe(
        Option.filter(
          (url) =>
            url.protocol === "https:" &&
            DOWNLOAD_HOSTS.has(url.host) &&
            url.username === "" &&
            url.password === "",
        ),
        Option.map((url) => url.href),
      )
    : Option.none();

/**
 * Sends a request and follows one redirect, to a download host and without
 * the token. A second redirect, and a redirect of any other request, comes
 * back as a failed status.
 */
const sendFollowingDownload =
  (client: HttpClient.HttpClient): Execute =>
  (request, what) =>
    send(client)(request, what).pipe(
      Effect.flatMap((response) =>
        response.status < 300 ||
        response.status >= 400 ||
        response.headers.location === undefined
          ? Effect.succeed(response)
          : Option.match(trustedDownload(response.headers.location), {
              onNone: () =>
                Effect.fail(
                  refuse(
                    `${what} points to an address Maia does not trust, so nothing was downloaded.`,
                  ),
                ),
              onSome: (url) =>
                send(client)(
                  HttpClientRequest.get(url, { headers: DOWNLOAD_HEADERS }),
                  what,
                ),
            }),
      ),
    );

const findAsset = (
  assets: readonly { readonly name: string; readonly url: string }[],
  version: string,
  name: string,
) => {
  const found = assets.find((asset) => asset.name === name);
  return found !== undefined && isAssetUrl(found.url)
    ? Effect.succeed(found.url)
    : Effect.fail(
        refuse(`The release v${version} has no ${quoted(name)} asset.`),
      );
};

const assetUrl = (transport: Transport, version: string, name: string) =>
  transport
    .fetchBytes(
      HttpClientRequest.get(
        `${GITHUB_API}/repos/${REPOSITORY}/releases/tags/v${version}`,
        { acceptJson: true, headers: transport.headers },
      ),
      MAX_JSON_BYTES,
      `the release v${version}`,
    )
    .pipe(
      Effect.flatMap((body) =>
        decodeRelease(body.toString("utf8")).pipe(
          Effect.mapError(() => unreachable(`the release v${version}`)),
        ),
      ),
      Effect.flatMap(({ assets }) => findAsset(assets, version, name)),
    );

const channelVersion = (fetchBytes: FetchBytes, channel: InstallableChannel) =>
  fetchBytes(
    HttpClientRequest.get(
      `${NPM_REGISTRY}/-/package/@maiaos%2Fnode/dist-tags`,
      { acceptJson: true },
    ),
    MAX_JSON_BYTES,
    "the npm dist-tags",
  ).pipe(
    Effect.flatMap((body) =>
      decodeDistributionTags(body.toString("utf8")).pipe(
        Effect.mapError(() => unreachable("the npm dist-tags")),
      ),
    ),
    Effect.flatMap((tags) => {
      const version = tags[channel];
      return version === undefined
        ? Effect.fail(refuse(`No ${channel} build is published on npm.`))
        : Effect.succeed(version);
    }),
  );

const makeSource = (
  client: HttpClient.HttpClient,
  token: Option.Option<Redacted.Redacted>,
) => {
  const fetchBytes = bytesFetcher(send(client));
  const downloadBytes = bytesFetcher(sendFollowingDownload(client));
  const transport = { fetchBytes, headers: githubHeaders(token) };
  return ReleaseSource.of({
    fetchAsset: (version, name) =>
      assetUrl(transport, version, name).pipe(
        Effect.flatMap((url) =>
          downloadBytes(
            HttpClientRequest.get(url, {
              headers: { ...transport.headers, ...DOWNLOAD_HEADERS },
            }),
            MAX_ASSET_BYTES,
            `${name} of v${version}`,
          ),
        ),
      ),
    resolveChannel: (channel) => channelVersion(fetchBytes, channel),
  });
};

/**
 * The platform `fetch` with redirects handed back instead of followed, so the
 * source decides where a download may go and never sends the token elsewhere.
 */
export const releaseHttpClientLayer: Layer.Layer<HttpClient.HttpClient> =
  FetchHttpClient.layer.pipe(
    Layer.provide(
      Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }),
    ),
  );

/** The real source: npm's registry for dist-tags, the GitHub API for release files. */
export const releaseSourceLayer: Layer.Layer<
  ReleaseSource,
  never,
  HttpClient.HttpClient
> = Layer.effect(
  ReleaseSource,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const token = yield* Config.option(Config.Redacted("GH_TOKEN")).pipe(
      Effect.orDie,
    );
    return makeSource(client, token);
  }),
);

import type { InstallableChannel } from "@maiaos/protocol";
import { Config, Context, Effect, Layer, Option, type Redacted } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  decodeDistributionTags,
  decodeRelease,
  DOWNLOAD_HEADERS,
  type Execute,
  type FetchBytes,
  GITHUB_API,
  githubHeaders,
  isAssetUrl,
  MAX_ASSET_BYTES,
  MAX_JSON_BYTES,
  NPM_REGISTRY,
  publicAsset,
  readBounded,
  REPOSITORY,
  REQUEST_DEADLINE,
  send,
  type Transport,
  trustedDownload,
  unreachable,
} from "../source/index.js";

import { quoted, refuse } from "./layout.js";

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

/** How a request reached GitHub: with `GH_TOKEN` through its API, or without one at the public address. */
type Access = "public" | "token";

/** What a refused request means, by how it reached GitHub. */
const refusalOf = (
  access: Access,
  status: number,
  what: string,
): NodeRuntimeError | undefined => {
  const code = String(status);
  if (access === "token" && [401, 403, 404].includes(status)) {
    return makeNodeRuntimeError(
      "release_failed",
      `${what} was refused (status ${code}). Check that GH_TOKEN can read ${REPOSITORY}, or unset it to download the public release files.`,
    );
  }
  if (access === "public" && status === 404) {
    return refuse(`${what} was not found: the release has no such file.`);
  }
  return access === "public" && (status === 403 || status === 429)
    ? makeNodeRuntimeError(
        "release_failed",
        `GitHub refused ${what} (status ${code}), most likely for its download limit; try again later.`,
      )
    : undefined;
};

const statusFailure = (
  access: Access,
  status: number,
  what: string,
): NodeRuntimeError =>
  refusalOf(access, status, what) ??
  makeNodeRuntimeError(
    "release_failed",
    `${what} failed (status ${String(status)}).`,
  );

const bytesFetcher =
  (execute: Execute, access: Access): FetchBytes =>
  (request, limit, what) =>
    execute(request, what).pipe(
      Effect.filterOrElse(
        (response) => response.status >= 200 && response.status < 300,
        (response) => Effect.fail(statusFailure(access, response.status, what)),
      ),
      Effect.flatMap((response) => readBounded(response, limit, what)),
      Effect.timeoutOrElse({
        duration: REQUEST_DEADLINE,
        orElse: () =>
          Effect.fail(unreachable(what, `timed out after ${REQUEST_DEADLINE}`)),
      }),
      Effect.scoped,
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    );

/** A size-bounded read of one public URL; it sends no credential. */
export const publicBytesFetcher = (client: HttpClient.HttpClient): FetchBytes =>
  bytesFetcher(send(client), "public");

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

/**
 * Release files come from the public address without `GH_TOKEN`, and
 * through the GitHub API with the token when the environment names one.
 */
const makeSource = (
  client: HttpClient.HttpClient,
  token: Option.Option<Redacted.Redacted>,
) => {
  const access: Access = Option.isSome(token) ? "token" : "public";
  const fetchBytes = bytesFetcher(send(client), access);
  const downloadBytes = bytesFetcher(sendFollowingDownload(client), access);
  const transport = { fetchBytes, headers: githubHeaders(token) };
  return ReleaseSource.of({
    fetchAsset: (version, name) =>
      access === "public"
        ? publicAsset(downloadBytes, version, name)
        : assetUrl(transport, version, name).pipe(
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
    resolveChannel: (channel) =>
      channelVersion(bytesFetcher(send(client), "public"), channel),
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

/** The real source: npm's registry for dist-tags; release files from the public address, or the GitHub API with `GH_TOKEN`. */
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

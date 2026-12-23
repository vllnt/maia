import { Option, Redacted } from "effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  GITHUB_API,
  MAX_ASSET_BYTES,
  PUBLIC_DOWNLOAD,
  REPOSITORY,
} from "./endpoints.js";
import type { FetchBytes } from "./transport.js";

export const githubHeaders = (token: Option.Option<Redacted.Redacted>) => ({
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

export const DOWNLOAD_HEADERS = {
  accept: "application/octet-stream",
  ["user-agent"]: "maia-node",
};

/** The asset endpoint of this repository and a number, with nothing before or after. */
export const isAssetUrl = (url: string): boolean =>
  url.startsWith(ASSET_URL_PREFIX) &&
  /^[0-9]+$/u.test(url.slice(ASSET_URL_PREFIX.length));

/**
 * A redirect target on a download host over HTTPS, with no credentials and no
 * port but the default. The URL parser drops an explicit `:443`, so the
 * request goes to the address without it.
 */
export const trustedDownload = (location: string): Option.Option<string> =>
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

/** One release file from the public address, following its one redirect to a download host. */
export const publicAsset = (
  downloadBytes: FetchBytes,
  version: string,
  name: string,
) =>
  downloadBytes(
    HttpClientRequest.get(
      `${PUBLIC_DOWNLOAD}/v${version}/${encodeURIComponent(name)}`,
      { headers: DOWNLOAD_HEADERS },
    ),
    MAX_ASSET_BYTES,
    `${name} of v${version}`,
  );

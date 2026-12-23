import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Fiber, Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { TestClock } from "effect/testing";
import { describe, expect, vi } from "vitest";

import {
  releaseHttpClientLayer,
  ReleaseSource,
  releaseSourceLayer,
} from "./source.js";

const TOKEN = "ghp_secret_token_value";
const VERSION = "0.1.0-nightly.20261023.1";
const API = "https://api.github.com/repos/vllnt/maia";
const ASSET_URL = `${API}/releases/assets/42`;
const PUBLIC_SUMS_URL = `https://github.com/vllnt/maia/releases/download/v${VERSION}/SHA256SUMS`;

type Answer = (
  request: HttpClientRequest.HttpClientRequest,
) =>
  | "network-error"
  | "no-answer"
  | Response
  | { readonly transportCause: unknown };

const sourceWith = (
  answer: Answer,
  environment?: Readonly<Record<string, string>>,
) => {
  const seen: HttpClientRequest.HttpClientRequest[] = [];
  const client = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      seen.push(request);
      const response = answer(request);
      if (response === "no-answer") return Effect.never;
      if (response === "network-error" || !(response instanceof Response)) {
        const cause =
          response === "network-error" ? undefined : response.transportCause;
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ cause, request }),
          }),
        );
      }
      return Effect.succeed(HttpClientResponse.fromWeb(request, response));
    }),
  );
  const layer = releaseSourceLayer.pipe(
    Layer.provide(client),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({ env: environment ?? { ["GH_TOKEN"]: TOKEN } }),
      ),
    ),
  );
  return { layer, seen };
};

const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { ["content-type"]: "application/json" },
  });

const releaseAnswer =
  (assetUrl = ASSET_URL): Answer =>
  (request) =>
    request.url.endsWith(`/releases/tags/v${VERSION}`)
      ? json({ assets: [{ name: "SHA256SUMS", url: assetUrl }] })
      : new Response("asset bytes");

const fetchSums = (layer: Layer.Layer<ReleaseSource>) =>
  ReleaseSource.use((source) => source.fetchAsset(VERSION, "SHA256SUMS")).pipe(
    Effect.provide(layer),
  );

describe("channel resolution", () => {
  it.effect(
    "reads the dist-tag from the npm registry without any credential",
    () =>
      Effect.gen(function* () {
        const { layer, seen } = sourceWith(() =>
          json({ canary: "0.1.0-canary.2", nightly: VERSION }),
        );

        const version = yield* ReleaseSource.use((source) =>
          source.resolveChannel("nightly"),
        ).pipe(Effect.provide(layer));

        expect(version).toBe(VERSION);
        expect(seen.map(({ url }) => url)).toEqual([
          "https://registry.npmjs.org/-/package/@maiaos%2Fnode/dist-tags",
        ]);
        expect(seen[0]?.headers.authorization).toBeUndefined();
      }),
  );

  it.effect("refuses a channel the registry has no tag for", () =>
    Effect.gen(function* () {
      const { layer } = sourceWith(() => json({ nightly: VERSION }));
      const error = yield* Effect.flip(
        ReleaseSource.use((source) => source.resolveChannel("canary")).pipe(
          Effect.provide(layer),
        ),
      );
      expect(error).toMatchObject({ code: "release_refused" });
      expect(error.message).toContain("canary");
    }),
  );

  it.effect("fails on an answer that is not a tag list", () =>
    Effect.gen(function* () {
      const { layer } = sourceWith(() => new Response("<html>"));
      const error = yield* Effect.flip(
        ReleaseSource.use((source) => source.resolveChannel("nightly")).pipe(
          Effect.provide(layer),
        ),
      );
      expect(error).toMatchObject({ code: "release_failed" });
    }),
  );

  it.effect("stops reading an answer past the size limit", () =>
    Effect.gen(function* () {
      const { layer } = sourceWith(
        () => new Response(Buffer.alloc(1024 * 1024 + 1, 0x20)),
      );
      const error = yield* Effect.flip(
        ReleaseSource.use((source) => source.resolveChannel("nightly")).pipe(
          Effect.provide(layer),
        ),
      );
      expect(error.message).toContain("larger than");
    }),
  );
});

describe("release assets", () => {
  it.effect(
    "finds the asset in the release by tag, then downloads it as a stream of bytes",
    () =>
      Effect.gen(function* () {
        const { layer, seen } = sourceWith(releaseAnswer());

        const bytes = yield* fetchSums(layer);

        expect(Buffer.from(bytes).toString()).toBe("asset bytes");
        expect(seen.map(({ url }) => url)).toEqual([
          `${API}/releases/tags/v${VERSION}`,
          ASSET_URL,
        ]);
        expect(seen[1]?.headers.accept).toBe("application/octet-stream");
      }),
  );

  it.effect("sends the token to the GitHub API only", () =>
    Effect.gen(function* () {
      const { layer, seen } = sourceWith(releaseAnswer());
      yield* fetchSums(layer);
      seen.forEach((request) => {
        expect(new URL(request.url).host).toBe("api.github.com");
        expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
      });
    }),
  );

  it.effect("sends no authorization header without a token", () =>
    Effect.gen(function* () {
      const { layer, seen } = sourceWith(releaseAnswer(), {});
      yield* fetchSums(layer);
      seen.forEach((request) => {
        expect(request.headers.authorization).toBeUndefined();
      });
    }),
  );

  const outside = [
    [
      "another host",
      "https://evil.example/repos/vllnt/maia/releases/assets/42",
    ],
    [
      "another repository",
      "https://api.github.com/repos/other/maia/releases/assets/42",
    ],
    [
      "a plain-text address",
      "http://api.github.com/repos/vllnt/maia/releases/assets/42",
    ],
    ["a query string", `${ASSET_URL}?redirect=1`],
    ["a fragment", `${ASSET_URL}#42`],
    ["an extra path segment", `${ASSET_URL}/content`],
    [
      "a path that climbs out of the asset",
      `${API}/releases/assets/../tags/v1`,
    ],
    ["a name instead of a number", `${API}/releases/assets/SHA256SUMS`],
    ["an encoded number", `${API}/releases/assets/%34%32`],
  ] as const;
  outside.forEach(([name, url]) => {
    it.effect(
      `never follows an asset address on ${name}, and the token stays home`,
      () =>
        Effect.gen(function* () {
          const { layer, seen } = sourceWith(releaseAnswer(url));
          const error = yield* Effect.flip(fetchSums(layer));
          expect(error).toMatchObject({ code: "release_refused" });
          expect(seen).toHaveLength(1);
          expect(error.message).not.toContain(TOKEN);
        }),
    );
  });

  it.effect("refuses a release without the asset", () =>
    Effect.gen(function* () {
      const { layer } = sourceWith(() => json({ assets: [] }));
      const error = yield* Effect.flip(fetchSums(layer));
      expect(error).toMatchObject({ code: "release_refused" });
      expect(error.message).toContain("SHA256SUMS");
    }),
  );

  [401, 403, 404].forEach((status) => {
    it.effect(
      `explains status ${String(status)} with the token to check, never the token itself, and calls no repository private`,
      () =>
        Effect.gen(function* () {
          const { layer } = sourceWith(() => new Response("no", { status }));
          const error = yield* Effect.flip(fetchSums(layer));
          expect(error).toMatchObject({ code: "release_failed" });
          expect(error.message).toContain("GH_TOKEN");
          expect(error.message).not.toContain(TOKEN);
          expect(error.message).not.toContain("private");
        }),
    );
  });

  it.effect(
    "without a token, downloads from the public release address and asks the GitHub API nothing",
    () =>
      Effect.gen(function* () {
        const target =
          "https://release-assets.githubusercontent.com/github-production-release-asset/42?sig=abc";
        const { layer, seen } = sourceWith(
          (request) =>
            request.url === PUBLIC_SUMS_URL
              ? redirect(target)
              : new Response("asset bytes"),
          {},
        );

        const bytes = yield* fetchSums(layer);

        expect(Buffer.from(bytes).toString()).toBe("asset bytes");
        expect(seen.map(({ url }) => url)).toEqual([PUBLIC_SUMS_URL, target]);
        seen.forEach((request) => {
          expect(request.headers.authorization).toBeUndefined();
        });
      }),
  );

  [403, 429].forEach((status) => {
    it.effect(
      `without a token, reads status ${String(status)} as GitHub's limit, not a private repository`,
      () =>
        Effect.gen(function* () {
          const { layer } = sourceWith(
            () => new Response("no", { status }),
            {},
          );
          const error = yield* Effect.flip(fetchSums(layer));
          expect(error).toMatchObject({ code: "release_failed" });
          expect(error.message).toContain("try again later");
          expect(error.message).not.toContain("private");
        }),
    );
  });

  it.effect(
    "without a token, reads status 404 as a release without the file",
    () =>
      Effect.gen(function* () {
        const { layer } = sourceWith(
          () => new Response("no", { status: 404 }),
          {},
        );
        const error = yield* Effect.flip(fetchSums(layer));
        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain("has no");
      }),
  );

  it.effect("reports a server error with its status", () =>
    Effect.gen(function* () {
      const { layer } = sourceWith(() => new Response("boom", { status: 502 }));
      const error = yield* Effect.flip(fetchSums(layer));
      expect(error.message).toContain("502");
    }),
  );

  it.effect("reports a network failure without the request details", () =>
    Effect.gen(function* () {
      const { layer } = sourceWith(() => "network-error");
      const error = yield* Effect.flip(fetchSums(layer));
      expect(error).toMatchObject({ code: "release_failed" });
      expect(error.message).not.toContain(TOKEN);
    }),
  );

  it.effect(
    "names a network failure's error code and nothing else it carries",
    () =>
      Effect.gen(function* () {
        const reset = Object.assign(
          new Error(`read ECONNRESET ${ASSET_URL}?token=${TOKEN}`),
          { code: "ECONNRESET" },
        );
        const { layer } = sourceWith(() => ({
          transportCause: new TypeError("fetch failed", { cause: reset }),
        }));
        const error = yield* Effect.flip(fetchSums(layer));
        expect(error.message).toMatch(/^Could not fetch .+ \(ECONNRESET\)\.$/u);
        expect(error.message).not.toContain(TOKEN);
        expect(error.message).not.toContain("https://");
      }),
  );

  it.effect("says a request ran past its deadline", () =>
    Effect.gen(function* () {
      const { layer } = sourceWith(() => "no-answer");
      const fiber = yield* Effect.forkChild(Effect.flip(fetchSums(layer)));
      yield* TestClock.adjust("5 minutes");
      const error = yield* Fiber.join(fiber);
      expect(error.message).toMatch(
        /^Could not fetch .+ \(timed out after 5 minutes\)\.$/u,
      );
    }),
  );

  it.effect("says an answer stopped partway", () =>
    Effect.gen(function* () {
      const { layer } = sourceWith((request) =>
        request.url.endsWith(`/releases/tags/v${VERSION}`)
          ? json({ assets: [{ name: "SHA256SUMS", url: ASSET_URL }] })
          : new Response(
              new ReadableStream({
                start: (controller) => {
                  controller.enqueue(new TextEncoder().encode("partial"));
                  controller.error(new Error(`reset at ${ASSET_URL}`));
                },
              }),
            ),
      );
      const error = yield* Effect.flip(fetchSums(layer));
      expect(error.message).toMatch(
        /^Could not fetch .+ \(the response stopped partway\)\.$/u,
      );
      expect(error.message).not.toContain("https://");
    }),
  );
});

const DOWNLOAD_HOSTS = [
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
] as const;

const redirect = (location: string, status = 302) =>
  new Response(undefined, { headers: { location }, status });

const redirectTo =
  (
    location: string,
    final: Answer = () => new Response("asset bytes"),
  ): Answer =>
  (request) => {
    if (request.url === ASSET_URL) {
      return redirect(location);
    }
    return request.url.endsWith(`/releases/tags/v${VERSION}`)
      ? json({ assets: [{ name: "SHA256SUMS", url: ASSET_URL }] })
      : final(request);
  };

describe("the redirect of an asset download", () => {
  DOWNLOAD_HOSTS.forEach((host) => {
    it.effect(`follows it to ${host} without the token`, () =>
      Effect.gen(function* () {
        const target = `https://${host}/github-production-release-asset/42?sig=abc`;
        const { layer, seen } = sourceWith(redirectTo(target));

        const bytes = yield* fetchSums(layer);

        expect(Buffer.from(bytes).toString()).toBe("asset bytes");
        expect(seen.map(({ url }) => url).slice(1)).toEqual([
          ASSET_URL,
          target,
        ]);
        expect(seen[1]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
        expect(seen[2]?.headers.authorization).toBeUndefined();
      }),
    );
  });

  it.effect("reads an explicit :443 as the default port and drops it", () =>
    Effect.gen(function* () {
      const host = DOWNLOAD_HOSTS[0];
      const { layer, seen } = sourceWith(
        redirectTo(`https://${host}:443/asset`),
      );

      yield* fetchSums(layer);

      expect(seen.map(({ url }) => url).slice(2)).toEqual([
        `https://${host}/asset`,
      ]);
    }),
  );

  const untrusted = [
    ["another host", "https://evil.example/asset"],
    [
      "a host that only starts like a download host",
      "https://objects.githubusercontent.com.evil.example/a",
    ],
    [
      "github.com itself",
      "https://github.com/vllnt/maia/releases/download/v1/a",
    ],
    [
      "the API host",
      "https://api.github.com/repos/vllnt/maia/releases/assets/43",
    ],
    ["a plain-text address", "http://objects.githubusercontent.com/asset"],
    ["a port", "https://objects.githubusercontent.com:8443/asset"],
    ["a user name", "https://user@objects.githubusercontent.com/asset"],
    ["a password", "https://:secret@objects.githubusercontent.com/asset"],
    ["a relative address", "/asset"],
    ["a value that is no address", "not an address"],
  ] as const;
  untrusted.forEach(([name, location]) => {
    it.effect(`refuses a redirect to ${name} and sends nothing there`, () =>
      Effect.gen(function* () {
        const { layer, seen } = sourceWith(redirectTo(location));

        const error = yield* Effect.flip(fetchSums(layer));

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).not.toContain(TOKEN);
        expect(seen.map(({ url }) => url)).toEqual([
          `${API}/releases/tags/v${VERSION}`,
          ASSET_URL,
        ]);
      }),
    );
  });

  it.effect("follows one redirect and no more", () =>
    Effect.gen(function* () {
      const target = `https://${DOWNLOAD_HOSTS[0]}/asset`;
      const second = `https://${DOWNLOAD_HOSTS[1]}/asset`;
      const { layer, seen } = sourceWith(
        redirectTo(target, () => redirect(second)),
      );

      const error = yield* Effect.flip(fetchSums(layer));

      expect(error).toMatchObject({ code: "release_failed" });
      expect(error.message).toContain("302");
      expect(seen).toHaveLength(3);
    }),
  );

  it.effect("does not follow the redirect of a release lookup", () =>
    Effect.gen(function* () {
      const { layer, seen } = sourceWith(() => redirect(ASSET_URL, 301));

      const error = yield* Effect.flip(fetchSums(layer));

      expect(error).toMatchObject({ code: "release_failed" });
      expect(seen).toHaveLength(1);
    }),
  );
});

describe("the HTTP client of the real commands", () => {
  it.effect(
    "asks the platform fetch to hand a redirect back instead of following it",
    () =>
      Effect.gen(function* () {
        const fetch = vi
          .fn<typeof globalThis.fetch>()
          .mockResolvedValue(new Response("ok"));

        yield* HttpClient.HttpClient.use((client) =>
          client.get("https://api.github.com/rate_limit"),
        ).pipe(
          Effect.provide(releaseHttpClientLayer),
          Effect.provideService(FetchHttpClient.Fetch, fetch),
          Effect.scoped,
        );

        expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
      }),
  );
});

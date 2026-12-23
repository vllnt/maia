import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it as effectIt } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { platformLayer } from "../../testing/host.js";
import { type TarEntry, tarOf } from "../testing/tar.js";

import { fetchVerifiedRelease, resolveChannelVersion } from "./fetch.js";

const VERSION = "1.0.0-canary.7";
const NAMES = ["node", "agent"] as const;

const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
});
const keysWith = (expires: string) =>
  `{"keys":[{"expires":${expires},"key":"${publicKey
    .export({ format: "der", type: "spki" })
    .toString(
      "base64",
    )}","keyid":"SHA256:test","keytype":"ecdsa-sha2-nistp256","scheme":"ecdsa-sha2-nistp256"}]}`;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-fetch-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

/** A gzip tarball of `package/` holding one marker file and any planted extras. */
const packTarball = (name: string, extra: readonly TarEntry[]): Buffer =>
  tarOf([{ data: name, name: "package/dist/bin/marker.txt" }, ...extra]);

type Registry = {
  readonly client: Layer.Layer<HttpClient.HttpClient>;
  readonly requested: string[];
};

type Faults = {
  readonly badSignature?: boolean;
  readonly expiredKey?: boolean;
  /** Entries a signed `agent` tarball carries besides its marker file. */
  readonly extra?: readonly TarEntry[];
  readonly foreignTarball?: boolean;
  /** The expiry instant of the registry key; it never expires by default. */
  readonly keyExpires?: string;
  /** Runs while the registry answers the first package's tarball. */
  readonly onFirstTarball?: Effect.Effect<void>;
  /** The endpoint that answers with a redirect to another host. */
  readonly redirect?: "keys" | "packument" | "tarball";
  readonly tamper?: string;
};

const expiryOf = (faults: { expiredKey?: boolean; keyExpires?: string }) => {
  if (faults.expiredKey) return '"2020-01-01T00:00:00Z"';
  return faults.keyExpires === undefined
    ? "null"
    : JSON.stringify(faults.keyExpires);
};

const redirected = (): Response =>
  new Response(undefined, {
    headers: { location: "https://example.invalid/elsewhere" },
    status: 302,
  });

const registry = (faults: Faults = {}): Registry => {
  const tarballs = new Map(
    NAMES.map(
      (name) =>
        [
          name,
          packTarball(name, name === "agent" ? (faults.extra ?? []) : []),
        ] as const,
    ),
  );
  const requested: string[] = [];
  const documentFor = (name: (typeof NAMES)[number]) => {
    const full = `@maiaos/${name}`;
    const integrity = `sha512-${createHash("sha512")
      .update(tarballs.get(name) ?? "")
      .digest("base64")}`;
    const signed = faults.badSignature
      ? `${full}@other:${integrity}`
      : `${full}@${VERSION}:${integrity}`;
    return {
      dist: {
        integrity,
        signatures: [
          {
            keyid: "SHA256:test",
            sig: createSign("SHA256").update(signed).sign(privateKey, "base64"),
          },
        ],
        tarball: faults.foreignTarball
          ? `https://example.invalid/${name}.tgz`
          : `https://registry.npmjs.org/${full}/-/${name}-${VERSION}.tgz`,
      },
      name: full,
      version: VERSION,
    };
  };
  const answer = (url: string): Response => {
    requested.push(url);
    if (url.endsWith("/-/npm/v1/keys")) {
      return faults.redirect === "keys"
        ? redirected()
        : new Response(keysWith(expiryOf(faults)));
    }
    const tarball = /\/-\/(node|agent)-/u.exec(url)?.[1];
    if (tarball !== undefined) {
      if (faults.redirect === "tarball") return redirected();
      const bytes = Buffer.from(
        tarballs.get(tarball as (typeof NAMES)[number]) ?? "",
      );
      if (faults.tamper === tarball)
        bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
      return new Response(bytes);
    }
    const name = /%2F(node|agent)\//u.exec(url)?.[1];
    if (faults.redirect === "packument") return redirected();
    return name === undefined
      ? new Response("not found", { status: 404 })
      : Response.json(documentFor(name as (typeof NAMES)[number]));
  };
  return {
    client: Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.gen(function* () {
          if (request.url.includes("/-/node-")) {
            yield* faults.onFirstTarball ?? Effect.void;
          }
          return HttpClientResponse.fromWeb(request, answer(request.url));
        }),
      ),
    ),
    requested,
  };
};

type Outcome = { error?: string; manifest?: string };

const run = (faults: Faults, directory: string) =>
  Effect.gen(function* () {
    const { client, requested } = registry(faults);
    const exit = yield* fetchVerifiedRelease({
      directory,
      version: VERSION,
    }).pipe(
      Effect.provide(Layer.merge(client, platformLayer)),
      Effect.match({
        onFailure: (error): Outcome => ({ error: error.message }),
        onSuccess: (manifest): Outcome => ({ manifest }),
      }),
    );
    return { ...exit, requested };
  });

describe("fetchVerifiedRelease", () => {
  it("unpacks the two packages in the layout the installer reads, and no CLI package", async () => {
    const directory = join(root, "stage");
    const result = await Effect.runPromise(run({}, directory));
    expect(result.manifest).toBe(
      join(
        directory,
        "node_modules/@maiaos/node/dist/bin/maia-node.release.json",
      ),
    );
    const markers = await Promise.all(
      NAMES.map((name) =>
        readFile(
          join(directory, "node_modules/@maiaos", name, "dist/bin/marker.txt"),
          "utf8",
        ),
      ),
    );
    expect(markers).toEqual([...NAMES]);
    expect(existsSync(join(directory, "node_modules/@maiaos/cli"))).toBe(false);
    expect(
      result.requested.some((url) => /%2Fcli\/|\/-\/cli-/u.test(url)),
    ).toBe(false);
  });

  it("refuses a tarball that differs from its registry integrity and unpacks nothing for it", async () => {
    const directory = join(root, "stage");
    const result = await Effect.runPromise(run({ tamper: "agent" }, directory));
    expect(result.error).toContain(
      "@maiaos/agent@1.0.0-canary.7 does not match",
    );
    expect(existsSync(join(directory, "node_modules/@maiaos/agent"))).toBe(
      false,
    );
  });

  it("refuses a bad signature before downloading any tarball", async () => {
    const result = await Effect.runPromise(
      run({ badSignature: true }, join(root, "stage")),
    );
    expect(result.error).toContain("no valid npm registry signature");
    expect(result.requested.some((url) => url.endsWith(".tgz"))).toBe(false);
  });

  it("refuses a tarball URL outside the registry", async () => {
    const result = await Effect.runPromise(
      run({ foreignTarball: true }, join(root, "stage")),
    );
    expect(result.error).toContain("outside the registry");
    expect(
      result.requested.some((url) => url.includes("example.invalid")),
    ).toBe(false);
  });

  effectIt.effect(
    "reads the clock for each package, so a key that expires midway fails the rest",
    () =>
      Effect.gen(function* () {
        const result = yield* run(
          {
            keyExpires: "1970-01-01T00:00:10Z",
            onFirstTarball: TestClock.adjust("10 seconds"),
          },
          join(root, "stage"),
        );
        expect(result.error).toContain("@maiaos/agent");
        expect(result.error).toContain("no valid npm registry signature");
        expect(existsSync(join(root, "stage/node_modules/@maiaos/node"))).toBe(
          true,
        );
        expect(existsSync(join(root, "stage/node_modules/@maiaos/agent"))).toBe(
          false,
        );
      }),
  );

  it("refuses a registry key that has expired", async () => {
    const result = await Effect.runPromise(
      run({ expiredKey: true }, join(root, "stage")),
    );
    expect(result.error).toContain("no valid npm registry signature");
  });

  it.each([
    [
      "a symbolic link",
      { linkname: "/etc/passwd", name: "package/dist/bin/maia.mjs", type: "2" },
    ],
    ["a parent path", { data: "x", name: "package/../../escape" }],
  ] satisfies readonly [string, TarEntry][])(
    "refuses a signed tarball with %s and leaves nothing of it staged",
    async (_label, entry) => {
      const directory = join(root, "stage");
      const result = await Effect.runPromise(
        run({ extra: [entry] }, directory),
      );
      expect(result.error).toContain("archive");
      expect(existsSync(join(directory, "node_modules/@maiaos/agent"))).toBe(
        false,
      );
      expect(existsSync(join(root, "escape"))).toBe(false);
    },
  );

  it("still refuses an in-tree link in an npm package through the default unpack path", async () => {
    const directory = join(root, "stage");
    const result = await Effect.runPromise(
      run(
        {
          extra: [
            {
              linkname: "marker.txt",
              name: "package/dist/bin/alias",
              type: "2",
            },
          ],
        },
        directory,
      ),
    );
    expect(result.error).toContain("archive");
    expect(existsSync(join(directory, "node_modules/@maiaos/agent"))).toBe(
      false,
    );
  });

  it.each(["keys", "packument", "tarball"] as const)(
    "refuses a redirect from the %s endpoint",
    async (redirect) => {
      const result = await Effect.runPromise(
        run({ redirect }, join(root, "stage")),
      );
      expect(result.error).toContain("Could not");
      expect(
        result.requested.some((url) => url.includes("example.invalid")),
      ).toBe(false);
    },
  );

  it("refuses an invalid version without a request", async () => {
    const { client, requested } = registry();
    const message = await Effect.runPromise(
      fetchVerifiedRelease({ directory: root, version: "../1" }).pipe(
        Effect.provide(Layer.merge(client, platformLayer)),
        Effect.match({
          onFailure: (error) => error.message,
          onSuccess: () => "",
        }),
      ),
    );
    expect(message).toBe("The release version is invalid.");
    expect(requested).toEqual([]);
  });
});

describe("registry setting", () => {
  it.each([
    "http://registry.npmjs.org",
    "https://user:pw@host",
    "https://host/",
    "https://host?x=1",
  ])("refuses %s without a request", async (registryUrl) => {
    const { client, requested } = registry();
    const message = await Effect.runPromise(
      fetchVerifiedRelease({
        directory: root,
        registry: registryUrl,
        version: VERSION,
      }).pipe(
        Effect.provide(Layer.merge(client, platformLayer)),
        Effect.match({
          onFailure: (error) => error.message,
          onSuccess: () => "",
        }),
      ),
    );
    expect(message).toBe("The registry URL is invalid.");
    expect(requested).toEqual([]);
  });
});

describe("resolveChannelVersion", () => {
  it("names the exact version a dist-tag points at", async () => {
    const { client } = registry();
    const version = await Effect.runPromise(
      resolveChannelVersion("https://registry.npmjs.org", "canary").pipe(
        Effect.provide(client),
      ),
    );
    expect(version).toBe(VERSION);
  });
});

import { join } from "node:path";

import { Clock, Effect, type FileSystem, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  publicBytesFetcher,
  RELEASE_MANIFEST,
} from "../../../release/index.js";
import { withTrustAdvice } from "../../../settings/index.js";
import { RemoteInstallError } from "../../install/index.js";

import { unpackArchive } from "./archive.js";
import {
  hasValidRegistrySignature,
  matchesIntegrity,
  type RegistryKeys,
  registryKeysSchema,
} from "./signature.js";

/** The public npm registry: the default source of every release. */
export const NPM_REGISTRY = "https://registry.npmjs.org";
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_TARBALL_BYTES = 64 * 1024 * 1024;
/**
 * The packages a Node install needs, in the layout `readReleaseArtifacts`
 * reads. The CLI bundle travels inside `@maiaos/node`; a release from before
 * that change has no `maia.mjs`, so `readReleaseArtifacts` refuses it.
 */
const PACKAGES = ["node", "agent"] as const;
/** An `https://` base without credentials, query or trailing slash. */
export const REGISTRY_PATTERN =
  /^https:\/\/[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?(\/[A-Za-z0-9._~-]{1,64}){0,4}$/u;
const CHANNEL_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u;
const VERSION_PATTERN = /^[0-9A-Za-z.-]{1,64}$/u;

const versionSchema = Schema.Struct({
  dist: Schema.Struct({
    integrity: Schema.String,
    signatures: Schema.Array(
      Schema.Struct({ keyid: Schema.String, sig: Schema.String }),
    ),
    tarball: Schema.String,
  }),
  name: Schema.String,
  version: Schema.String.check(Schema.isPattern(VERSION_PATTERN)),
});

const decodeVersion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(versionSchema),
);
const decodeKeys = Schema.decodeUnknownEffect(
  Schema.fromJsonString(registryKeysSchema),
);

const refuse = (message: string) =>
  new RemoteInstallError({ code: "artifacts_invalid", message });

const packageName = (package_: (typeof PACKAGES)[number]) =>
  `@maiaos/${package_}`;

const fetchJson = <TValue>(
  url: string,
  what: string,
  decode: (text: string) => Effect.Effect<TValue, unknown>,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const body = yield* publicBytesFetcher(client)(
      HttpClientRequest.get(url, { acceptJson: true }),
      MAX_JSON_BYTES,
      what,
    );
    return yield* decode(body.toString("utf8"));
  }).pipe(
    Effect.mapError((cause) =>
      refuse(
        withTrustAdvice(`Could not read ${what} from the registry.`, cause),
      ),
    ),
  );

const publishedVersion = (
  registry: string,
  name: string,
  versionOrTag: string,
) =>
  fetchJson(
    `${registry}/${name.replaceAll("/", "%2F")}/${versionOrTag}`,
    `${name}@${versionOrTag}`,
    decodeVersion,
  );

/**
 * The exact version of `@maiaos/node` that a dist-tag names now. The caller
 * pins every later read to this version, so a tag that moves cannot mix
 * releases.
 */
export const resolveChannelVersion = (
  registry: string,
  channel: string,
): Effect.Effect<string, RemoteInstallError, HttpClient.HttpClient> =>
  REGISTRY_PATTERN.test(registry) && CHANNEL_PATTERN.test(channel)
    ? publishedVersion(registry, packageName("node"), channel).pipe(
        Effect.map(({ version }) => version),
      )
    : Effect.fail(refuse("The registry URL or channel is invalid."));

const tarballUrl = (registry: string, name: string, version: string) =>
  `${registry}/${name}/-/${name.split("/")[1] ?? ""}-${version}.tgz`;

type PackageTarget = {
  readonly destination: string;
  readonly keys: RegistryKeys;
  readonly name: string;
  readonly registry: string;
  readonly version: string;
};

type Published = typeof versionSchema.Type;

/** The reason to distrust the registry's answer, or undefined when it holds up. */
const refusalFor = (
  target: PackageTarget,
  published: Published,
  now: number,
): string | undefined => {
  const { keys, name, registry, version } = target;
  const { dist } = published;
  const label = `${name}@${version}`;
  if (published.name !== name || published.version !== version) {
    return `The registry answered for another package than ${label}.`;
  }
  const signed = {
    integrity: dist.integrity,
    name,
    signatures: dist.signatures,
    version,
  };
  if (!hasValidRegistrySignature(signed, keys, now)) {
    return `${label} has no valid npm registry signature.`;
  }
  return dist.tarball === tarballUrl(registry, name, version)
    ? undefined
    : `${label} names a tarball outside the registry.`;
};

const download = (url: string, label: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    return yield* publicBytesFetcher(client)(
      HttpClientRequest.get(url),
      MAX_TARBALL_BYTES,
      label,
    );
  }).pipe(
    Effect.mapError((cause) =>
      refuse(withTrustAdvice(`Could not download ${label}.`, cause)),
    ),
  );

/**
 * Stages one package at one exact version. It checks the registry signature
 * first, downloads the tarball, matches it against the signed integrity and
 * unpacks it last, so a mismatch refuses before anything lands on disk.
 */
const stagePackage = (target: PackageTarget) =>
  Effect.gen(function* () {
    const { destination, name, registry, version } = target;
    const label = `${name}@${version}`;
    const published = yield* publishedVersion(registry, name, version);
    const now = yield* Clock.currentTimeMillis;
    const reason = refusalFor(target, published, now);
    if (reason !== undefined) return yield* Effect.fail(refuse(reason));
    const bytes = yield* download(published.dist.tarball, label);
    if (!matchesIntegrity(bytes, published.dist.integrity)) {
      return yield* Effect.fail(
        refuse(`${label} does not match its registry integrity.`),
      );
    }
    yield* unpackArchive(bytes, destination);
  });

type ReleaseRequest = {
  readonly directory: string;
  /** An `https://` registry base without a trailing slash; the public npm registry by default. */
  readonly registry?: string;
  readonly version: string;
};

const requestRefusal = (request: ReleaseRequest): string | undefined => {
  if (!VERSION_PATTERN.test(request.version)) {
    return "The release version is invalid.";
  }
  return REGISTRY_PATTERN.test(request.registry ?? NPM_REGISTRY)
    ? undefined
    : "The registry URL is invalid.";
};

/**
 * Downloads `@maiaos/node` and `@maiaos/agent` at one exact
 * version into `directory/node_modules/@maiaos`, each checked against the
 * npm registry signature and sha512 integrity. Returns the path of the
 * release manifest `readReleaseArtifacts` takes. The caller owns `directory`,
 * which must be empty.
 */
export const fetchVerifiedRelease = (
  request: ReleaseRequest,
): Effect.Effect<
  string,
  RemoteInstallError,
  FileSystem.FileSystem | HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const { directory, version } = request;
    const reason = requestRefusal(request);
    if (reason !== undefined) return yield* Effect.fail(refuse(reason));
    const registry = request.registry ?? NPM_REGISTRY;
    const keys = yield* fetchJson(
      `${registry}/-/npm/v1/keys`,
      "the npm registry keys",
      decodeKeys,
    );
    yield* Effect.forEach(PACKAGES, (package_) =>
      stagePackage({
        destination: join(directory, "node_modules/@maiaos", package_),
        keys,
        name: packageName(package_),
        registry,
        version,
      }),
    );
    return join(directory, RELEASE_MANIFEST);
  });

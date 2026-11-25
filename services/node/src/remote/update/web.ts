import { basename, dirname, join, resolve } from "node:path";

import {
  Duration,
  Effect,
  FileSystem,
  Option,
  Schema,
  type Scope,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { ReleaseSource, runProcess, sha256Hex } from "../../release/index.js";
import { localEnvironment } from "../command/index.js";
import { RemoteInstallError } from "../install/index.js";

import { type ArchiveLimits, unpackArchive } from "./archive.js";
import type { UpdaterWeb } from "./config.js";
import { requireTrustedPath, type TrustedPath } from "./lock.js";
import type { WebState } from "./state.js";

/** The digest file the Node package of a release carries beside its manifest. */
const DIGEST_FILE = "maia-web.release.digest.json";
/** The file that marks a release folder as a web release; the swap program reads it. */
const RELEASE_FILE = "maia-web.release.json";
const STAGING_PREFIX = ".staging-";
/** The releases folder: its owner writes it, and the web app's units read it. */
const RELEASES_MODE = 0o755;
const MAX_DIGEST_BYTES = 4096;
/** The longest sentence a failure keeps: the protocol's bound for a reason, so a client always reads it whole. */
const MAX_TEXT_LENGTH = 256;
/** The exit status of the swap program when another swap holds its lock. */
const BUSY_EXIT = 75;
/** The swap program ends by itself within 120 seconds; the updater kills it 30 seconds later. */
const SWAP_DEADLINE = Duration.seconds(150);
/** A release version a folder can carry as its one path segment. */
const RELEASE_NAME = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/u;

/** Failed steps for one release after which the updater stops trying it. */
export const MAX_WEB_ATTEMPTS = 3;

/**
 * The limits for unpacking the web archive, about twice what the web release
 * measured on the built app: 42,358,272 expanded bytes (88 MiB allowed), 2,859
 * tar headers for 1,627 entries, which are 1,300 files, 298 folders and 29
 * links (6,144 headers and entries and 64 links allowed). The archive itself is
 * 12.6 MB.
 */
export const WEB_ARCHIVE_LIMITS = {
  maximumBytes: 88 * 1024 * 1024,
  maximumEntries: 6144,
  maximumLinks: 64,
} as const satisfies ArchiveLimits;

/**
 * What one web step did. `none` means the release ships no web app, `busy`
 * that another swap is running, `current` that the release was live already.
 */
export type WebOutcome = "busy" | "current" | "failed" | "none" | "swapped";

export type WebReport = {
  readonly detail?: string;
  readonly outcome: WebOutcome;
};

/**
 * The report of a step and the web record the state keeps after it. A step
 * that changes nothing gives back the record it got, the same object.
 */
export type WebResult = {
  readonly report: WebReport;
  readonly web: WebState;
};

/** What the run asks of the web step. */
export type WebRequest = {
  /** The time of the run, in epoch milliseconds. */
  readonly now: number;
  /** The web record the state holds. */
  readonly previous: WebState;
  /** The release the local Node runs, which the web app should serve. */
  readonly version: string;
  readonly web: UpdaterWeb;
};

export type WebInput<TContext> = WebRequest & {
  /** The updater config that named the web step, which must be as private as the program it names. */
  readonly configFile: string;
  /**
   * Stages the release the local Node runs and gives the path of its manifest.
   * The staging checked the registry signature and integrity of that package,
   * so the digest file beside the manifest anchors all trust in the web archive.
   */
  readonly stage: Effect.Effect<
    string,
    RemoteInstallError,
    Scope.Scope | TContext
  >;
};

const failure = (message: string) =>
  new RemoteInstallError({ code: "blocked", message });

const bounded = (text: string): string =>
  text
    .replaceAll(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, MAX_TEXT_LENGTH);

const assetOf = (version: string): string => `maia-web-${version}.tgz`;

const digestSchema = Schema.Struct({
  asset: Schema.String,
  bytes: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ maximum: Number.MAX_SAFE_INTEGER, minimum: 1 }),
  ),
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  version: Schema.String,
});

const decodeDigest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(digestSchema),
  { onExcessProperty: "error" },
);

type Digest = typeof digestSchema.Type;

/**
 * The digest of the web archive of `version`, or nothing when the release
 * ships none. A file with more or fewer than the four keys, or one that names
 * another version or asset, fails.
 */
const readDigest = (manifest: string, version: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const file = join(dirname(manifest), DIGEST_FILE);
    if (!(yield* fileSystem.exists(file))) return;
    const info = yield* fileSystem.stat(file);
    if (info.type !== "File" || Number(info.size) > MAX_DIGEST_BYTES) {
      return yield* Effect.fail(
        failure("The web digest file of the release is not a small file."),
      );
    }
    const digest: Digest = yield* fileSystem.readFileString(file).pipe(
      Effect.flatMap(decodeDigest),
      Effect.mapError(() =>
        failure("The web digest file of the release is not valid."),
      ),
    );
    if (digest.version !== version || digest.asset !== assetOf(version)) {
      return yield* Effect.fail(
        failure("The web digest file of the release names another release."),
      );
    }
    return digest;
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        failure("The web digest file of the release cannot be read."),
      ),
    ),
  );

/** The archive, checked against the digest before the step writes anything. */
const fetchArchive = (digest: Digest, version: string) =>
  ReleaseSource.use((source) => source.fetchAsset(version, digest.asset)).pipe(
    Effect.mapError((error) => failure(error.message)),
    Effect.filterOrFail(
      (bytes) =>
        bytes.byteLength === digest.bytes && sha256Hex(bytes) === digest.sha256,
      () =>
        failure(
          `${digest.asset} does not match the digest in the Node package; nothing was written.`,
        ),
    ),
  );

/**
 * Fails unless the path is a real file or folder owned by this user that no
 * one else can write: the updater runs the swap program the config names and
 * trusts what the releases folder holds.
 */
const requireTrusted = (trusted: TrustedPath) =>
  requireTrustedPath(trusted).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        failure(
          `${trusted.label} ${trusted.path} is missing or cannot be read.`,
        ),
      ),
    ),
  );

/** Makes a missing releases folder and checks the folder as `requireTrusted` does. */
const trustedReleases = (web: UpdaterWeb) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const releases = resolve(web.releases);
    yield* fileSystem
      .makeDirectory(releases, { mode: RELEASES_MODE, recursive: true })
      .pipe(
        Effect.mapError(() =>
          failure(`The web releases folder ${releases} cannot be made.`),
        ),
      );
    yield* requireTrusted({
      label: "The web releases folder",
      path: releases,
      type: "Directory",
    });
    return releases;
  });

/**
 * Unpacks the archive into a private staging folder inside `releases` and
 * renames it to the release's name in one step, so a folder with that name
 * always holds a whole release. A failure removes the staging folder.
 */
const installRelease = (
  releases: string,
  version: string,
  archive: Uint8Array,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const staging = yield* fileSystem.makeTempDirectory({
      directory: releases,
      prefix: STAGING_PREFIX,
    });
    yield* unpackArchive(archive, staging, WEB_ARCHIVE_LIMITS).pipe(
      Effect.andThen(fileSystem.rename(staging, join(releases, version))),
      Effect.onError(() =>
        fileSystem
          .remove(staging, { force: true, recursive: true })
          .pipe(Effect.ignore),
      ),
    );
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        failure("Could not write the web release into the releases folder."),
      ),
    ),
  );

/** What the swap program reported live: the release and the one before it, empty when none. */
type Live = { readonly previous: string; readonly version: string };

const liveOf = (stdout: string): Live => {
  const fields = new Map(
    stdout.split("\n").flatMap((line): [string, string][] => {
      const at = line.indexOf("=");
      return at < 1 ? [] : [[line.slice(0, at), line.slice(at + 1)]];
    }),
  );
  return {
    previous: fields.get("previous") ?? "",
    version: fields.get("version") ?? "",
  };
};

const reasonOf = (stderr: string): string => {
  const line = stderr.split("\n").find((text) => text.trim() !== "");
  return line === undefined ? "" : `: ${bounded(line)}`;
};

/**
 * Runs the swap program with no shell, the local environment and a deadline.
 * Gives what it reported live, or none when another swap holds its lock; any
 * other exit, a timeout or a missing program fails.
 */
const askSwap = (web: UpdaterWeb, arguments_: readonly string[]) =>
  localEnvironment.pipe(
    Effect.flatMap((environment) =>
      runProcess(
        "maia-web-swap",
        ChildProcess.make(web.swap, arguments_, {
          env: environment,
          extendEnv: false,
          stderr: "pipe",
          stdin: "ignore",
          stdout: "pipe",
        }),
        SWAP_DEADLINE,
      ),
    ),
    Effect.mapError((error) => failure(error.message)),
    Effect.flatMap(({ exitCode, stderr, stdout }) => {
      if (exitCode === 0) return Effect.succeed(Option.some(liveOf(stdout)));
      return exitCode === BUSY_EXIT
        ? Effect.succeed(Option.none<Live>())
        : Effect.fail(
            failure(
              `The swap program ended with status ${String(exitCode)}${reasonOf(stderr)}`,
            ),
          );
    }),
  );

/**
 * Whether the folder belongs to this step: not a link, and either a staging
 * folder a dead run left, or a folder of a web release. The check keeps a
 * releases path set to the wrong folder from costing anything but the web
 * releases and staging folders in it.
 */
const isOurs = (path: string, name: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const isLink = yield* fileSystem.readLink(path).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (isLink || (yield* fileSystem.stat(path)).type !== "Directory") {
      return false;
    }
    return name.startsWith(STAGING_PREFIX)
      ? true
      : RELEASE_NAME.test(name) &&
          (yield* fileSystem.exists(join(path, RELEASE_FILE)));
  }).pipe(Effect.orElseSucceed(() => false));

/**
 * Removes a folder of `releases`. A release folder first takes a staging
 * name, so a removal cut short leaves a staging folder, which the next tidy
 * removes, and never part of a release under the release's name.
 */
const removeFolder = (releases: string, name: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = join(releases, name);
    if (name.startsWith(STAGING_PREFIX)) {
      return yield* fileSystem.remove(path, { force: true, recursive: true });
    }
    const doomed = yield* fileSystem.makeTempDirectory({
      directory: releases,
      prefix: STAGING_PREFIX,
    });
    yield* fileSystem.rename(path, doomed);
    yield* fileSystem.remove(doomed, { force: true, recursive: true });
  });

/**
 * Removes the release folders directly under `releases` but the live one and
 * the one before it, and the staging folders. The swap program reports the
 * one before by its real path; a path outside the releases folder keeps
 * nothing. A removal never follows a link, and a failure leaves the folder
 * for the next swap: the swap itself succeeded.
 */
const tidy = (releases: string, version: string, previous: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const folders = [releases, yield* fileSystem.realPath(releases)];
    const keep = new Set(
      folders.includes(dirname(previous))
        ? [version, basename(previous)]
        : [version],
    );
    const names = yield* fileSystem.readDirectory(releases);
    yield* Effect.forEach(
      names.filter((name) => !keep.has(name)),
      (name) =>
        Effect.gen(function* () {
          if (yield* isOurs(join(releases, name), name)) {
            yield* removeFolder(releases, name);
          }
        }),
      { discard: true },
    );
  }).pipe(Effect.ignore);

const hasFolder = (folder: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.exists(folder);
  }).pipe(
    Effect.mapError(() =>
      failure("The releases folder of the web app cannot be read."),
    ),
  );

const busy = (previous: WebState): WebResult => ({
  report: {
    detail: "Another swap is running; the next run tries again.",
    outcome: "busy",
  },
  web: previous,
});

/**
 * The release ships no web app: the record names it, so the next runs do not
 * stage its Node package again to find that out.
 */
const none = ({ previous, version }: WebRequest): WebResult => ({
  report: { detail: "This release ships no web app.", outcome: "none" },
  web: previous.none === version ? previous : { ...previous, none: version },
});

/** Whether the record says this release is live and holds nothing else. */
const recordedLive = ({ previous, version }: WebRequest): boolean =>
  previous.live?.version === version &&
  previous.failure === undefined &&
  previous.none === undefined;

/**
 * The release is live: the record keeps that, with the time of the run that
 * first saw it, and drops everything else. A run that finds the record saying
 * so already gives it back unchanged.
 */
const liveNow = (
  request: WebRequest,
  outcome: "current" | "swapped",
): WebResult => ({
  report: { detail: `Web release ${request.version} is live.`, outcome },
  web:
    outcome === "current" && recordedLive(request)
      ? request.previous
      : { live: { at: request.now, version: request.version } },
});

/** The step failed: the record keeps the live release and counts the failure for this release. */
const failedWith = (
  { now, previous, version }: WebRequest,
  text: string,
): WebResult => ({
  report: { detail: text, outcome: "failed" },
  web: {
    ...previous,
    failure: {
      at: now,
      attempts:
        previous.failure?.version === version
          ? previous.failure.attempts + 1
          : 1,
      text,
      version,
    },
  },
});

/** The release failed its full count of steps, which ends the retries. */
const exhausted = ({ previous, version }: WebRequest): boolean =>
  previous.failure?.version === version &&
  previous.failure.attempts >= MAX_WEB_ATTEMPTS;

const givenUp = ({ previous, version }: WebRequest): WebResult => ({
  report: {
    detail: `Web release ${version} failed ${String(MAX_WEB_ATTEMPTS)} times and is not tried again until the Node runs another release; the last failure: ${previous.failure?.text ?? ""}`,
    outcome: "failed",
  },
  web: previous,
});

const named = (version: string): string =>
  version === "" ? "no release" : version;

/** Unpacks the release when its folder is missing, swaps to it and tidies the releases folder. */
const swapTo = (request: WebRequest, digest: Digest) =>
  Effect.gen(function* () {
    const { previous, version, web } = request;
    const releases = yield* trustedReleases(web);
    const folder = join(releases, version);
    if (!(yield* hasFolder(folder))) {
      yield* installRelease(
        releases,
        version,
        yield* fetchArchive(digest, version),
      );
    }
    const swapped = yield* askSwap(web, [folder]);
    if (Option.isNone(swapped)) return busy(previous);
    if (swapped.value.version !== version) {
      return yield* Effect.fail(
        failure(
          `The swap program reported ${named(swapped.value.version)} live, not ${version}.`,
        ),
      );
    }
    yield* tidy(releases, version, swapped.value.previous);
    return liveNow(request, "swapped");
  });

const stepFor = <TContext>(input: WebInput<TContext>) =>
  Effect.gen(function* () {
    const { configFile, previous, stage, version, web } = input;
    if (!RELEASE_NAME.test(version)) {
      return yield* Effect.fail(
        failure("The release version is not a name a folder can carry."),
      );
    }
    yield* requireTrusted({
      label: "The updater config",
      path: configFile,
      type: "File",
    });
    yield* requireTrusted({
      label: "The swap program",
      path: web.swap,
      type: "File",
    });
    const live = yield* askSwap(web, ["--status"]);
    if (Option.isNone(live)) return busy(previous);
    if (live.value.version === version) return liveNow(input, "current");
    if (exhausted(input)) return givenUp(input);
    if (previous.none === version) return none(input);
    const digest = yield* readDigest(yield* stage, version);
    if (digest === undefined) return none(input);
    return yield* swapTo(input, digest);
  });

/**
 * The web step for the release the local Node runs: checks that this user
 * owns the config, the swap program and the releases folder and that no one
 * else can write them, asks the swap program
 * which release is live and, when that is another release, reads the web
 * digest of the release, fetches the archive, checks its size and SHA-256,
 * unpacks it into `<releases>/<version>` and swaps to it. Every failure ends
 * the step with the old release still live; the run decides nothing about a
 * Node from the outcome. Three failed steps for one release stop the retries
 * until the Node runs another.
 */
export const runWebStep = <TContext>(
  input: WebInput<TContext>,
): Effect.Effect<
  WebResult,
  never,
  | ChildProcessSpawner
  | FileSystem.FileSystem
  | ReleaseSource
  | Scope.Scope
  | TContext
> =>
  stepFor(input).pipe(
    Effect.catch((error: RemoteInstallError) =>
      Effect.succeed(failedWith(input, bounded(error.message))),
    ),
  );

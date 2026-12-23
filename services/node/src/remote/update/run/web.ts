import { join, resolve } from "node:path";

import { Effect, FileSystem, Option, type Scope } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { type ReleaseSource, runProcess } from "../../../release/index.js";
import { localEnvironment } from "../../command/index.js";
import type { RemoteInstallError } from "../../install/index.js";
import type { UpdaterWeb } from "../config/index.js";
import { type ArchiveLimits, unpackArchive } from "../fetch/index.js";
import type { WebState } from "../state/index.js";
import { requireTrustedPath, type TrustedPath } from "../state/index.js";
import {
  bounded,
  BUSY_EXIT,
  type Digest,
  failure,
  fetchArchive,
  hasFolder,
  type Live,
  liveOf,
  MAX_WEB_ATTEMPTS,
  readDigest,
  reasonOf,
  RELEASE_NAME,
  RELEASES_MODE,
  STAGING_PREFIX,
  SWAP_DEADLINE,
  tidy,
  type WebReport,
} from "../web/index.js";
export {
  MAX_WEB_ATTEMPTS,
  type WebOutcome,
  type WebReport,
} from "../web/index.js";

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

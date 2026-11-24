import {
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { join } from "node:path";

import { Data, Effect, Exit, Option, Schedule, Schema } from "effect";

import { type Color, otherColor } from "./colors.ts";
import { Health, HealthError } from "./health.ts";
import { type BusyError, type LockError, withSwapLock } from "./lock.ts";
import {
  readState,
  type ServingState,
  StateError,
  statePath,
  writeState,
} from "./state.ts";
import { type UnitError, Units } from "./units.ts";

/** The file that names a release's version, at the top of the release folder. */
export const RELEASE_FILE = "maia-web.release.json";

/** The server a release runs, relative to the release folder: the standalone layout of this app. */
export const SERVER_FILE = join("apps", "web", "server.js");

const HEALTH_POLL = "500 millis";

/** A version names a release in the key=value lines, so it holds no space and no line break. */
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/u;

/** The release folder does not hold what a swap needs. The message names no content of the folder. */
export class ReleaseError extends Data.TaggedError("ReleaseError")<{
  readonly message: string;
}> {}

/** The swap used its whole time budget. */
export class SwapTimeout extends Data.TaggedError("SwapTimeout")<{
  readonly message: string;
}> {}

/** Every way a swap or a status read ends without a result. */
export type SwapError =
  | BusyError
  | HealthError
  | LockError
  | ReleaseError
  | StateError
  | SwapTimeout
  | UnitError;

export type SwapConfig = {
  readonly colorPorts: Readonly<Record<Color, number>>;
  /** How long the old colour keeps serving after the switch, so its running requests finish. */
  readonly drainMs: number;
  /** How long the new colour has to answer its health check. */
  readonly healthMs: number;
  /** The whole swap: when it runs out, the swap rolls back. */
  readonly overallMs: number;
  /** One diagnostic line for the operator (standard error), never the value of a secret. */
  readonly report: (line: string) => void;
  /** The state folder: `upstream.json`, `colors/` and `swap.lock`. */
  readonly root: string;
};

/** What a swap or a status read tells the caller: the live colour, its version and the release that was live before it. */
export type Live = {
  readonly color: string;
  readonly previous: string;
  readonly version: string;
};

type Release = { readonly directory: string; readonly version: string };

const releaseSchema = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(VERSION)),
});

const decodeRelease = Schema.decodeUnknownSync(
  Schema.fromJsonString(releaseSchema),
);

const invalid = (message: string) => new ReleaseError({ message });

const readVersion = (directory: string) =>
  Effect.tryPromise({
    catch: () => invalid(`The release folder has no valid ${RELEASE_FILE}.`),
    try: async () =>
      decodeRelease(await readFile(join(directory, RELEASE_FILE), "utf8"))
        .version,
  });

const requireServer = (directory: string) =>
  Effect.tryPromise({
    catch: () => invalid(`The release folder has no ${SERVER_FILE}.`),
    try: async () => {
      const info = await stat(join(directory, SERVER_FILE));
      if (!info.isFile()) throw new Error("not a file");
    },
  });

/** A release folder's real path and version, checked before the swap stops or starts anything. */
const readRelease = (folder: string) =>
  Effect.gen(function* () {
    const directory = yield* Effect.tryPromise({
      catch: () => invalid("The release folder does not exist."),
      try: () => realpath(folder),
    });
    const version = yield* readVersion(directory);
    yield* requireServer(directory);
    return { directory, version };
  });

/** Points the colour's link at a release folder in one rename: the colour's unit runs from this link. */
const pointColor = (root: string, color: Color, release: string) =>
  Effect.tryPromise({
    catch: () =>
      new StateError({ message: "The colour link cannot be replaced." }),
    try: async () => {
      const links = join(root, "colors");
      const link = join(links, color);
      const temporary = `${link}.${String(process.pid)}.tmp`;
      await mkdir(links, { recursive: true });
      await rm(temporary, { force: true });
      await symlink(release, temporary);
      await rename(temporary, link);
    },
  });

const liveOf = (state: ServingState | undefined): Live => ({
  color: state?.color ?? "",
  previous: state?.previous ?? "",
  version: state?.version ?? "",
});

/** The live colour, read without a change: empty values while nothing ever swapped in. */
export const status = (root: string): Effect.Effect<Live, StateError> =>
  readState(statePath(root)).pipe(
    Effect.map((state) => liveOf(Option.getOrUndefined(state))),
  );

/** What a swap has done so far, so a rollback undoes that much and no more. */
type Progress = {
  enabled: boolean;
  started: boolean;
  stoppingOld: boolean;
  switched: boolean;
};

/** One swap: the release, the colour that was live (if any), the colour it starts and its progress. */
type Plan = {
  readonly config: SwapConfig;
  readonly idle: Color;
  readonly live?: ServingState;
  readonly progress: Progress;
  readonly release: Release;
};

const awaitHealthy = (config: SwapConfig, color: Color) =>
  Effect.gen(function* () {
    const health = yield* Health;
    yield* health.check(config.colorPorts[color]).pipe(
      Effect.retry(Schedule.spaced(HEALTH_POLL)),
      Effect.timeoutOrElse({
        duration: config.healthMs,
        orElse: () =>
          Effect.fail(
            new HealthError({
              message: `${color} did not pass its health check`,
            }),
          ),
      }),
    );
  });

/**
 * Clears a failed state of a colour. A colour that crashed on an earlier
 * release stays failed, and systemd refuses to start it again for five minutes
 * until this runs. A colour that is not loaded has nothing to clear and makes
 * systemctl fail, so a failed clear changes nothing: the start that follows
 * names the real error.
 */
const clearFailed = (color: Color) =>
  Effect.gen(function* () {
    const units = yield* Units;
    yield* units.resetFailed(color).pipe(Effect.ignore);
  });

/** Starts the idle colour on the new release and waits until it serves. */
const bringUp = ({ config, idle, progress, release }: Plan) =>
  Effect.gen(function* () {
    const units = yield* Units;
    const health = yield* Health;
    yield* units.stop(idle);
    yield* clearFailed(idle);
    yield* health.vacant(config.colorPorts[idle]);
    yield* pointColor(config.root, idle, release.directory);
    progress.started = true;
    yield* units.start(idle);
    yield* awaitHealthy(config, idle);
    yield* units.enable(idle);
    progress.enabled = true;
  });

/** Stops a colour for good. A colour that stays enabled is harmless, so a failed disable warns and goes on. */
const retire = (color: Color, config: SwapConfig) =>
  Effect.gen(function* () {
    const units = yield* Units;
    yield* units.stop(color);
    yield* units.disable(color).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          config.report(`warning: ${error.message}`);
        }),
      ),
    );
  });

/** Switches the proxy's upstream by one atomic write, lets the old colour drain, then stops it. */
const cutOver = ({ config, idle, live, progress, release }: Plan) =>
  Effect.gen(function* () {
    const next: ServingState = {
      color: idle,
      previous: live?.release ?? "",
      release: release.directory,
      version: release.version,
    };
    yield* writeState(statePath(config.root), next);
    progress.switched = true;
    if (live !== undefined) {
      yield* Effect.sleep(config.drainMs);
      progress.stoppingOld = true;
      yield* retire(live.color, config);
    }
    return liveOf(next);
  });

/**
 * Puts the old state back as far as the swap got: the old colour live and the
 * new one stopped and disabled. Each step runs even when an earlier one fails.
 */
const rollback = ({ config, idle, live, progress }: Plan) =>
  Effect.gen(function* () {
    const units = yield* Units;
    const warn = (error: { readonly message: string }) =>
      Effect.sync(() => {
        config.report(`rollback: ${error.message}`);
      });
    const path = statePath(config.root);
    if (progress.switched) {
      yield* (
        live === undefined
          ? Effect.promise(() => rm(path, { force: true }))
          : writeState(path, live)
      ).pipe(Effect.catch(warn));
    }
    if (progress.started) {
      yield* units.stop(idle).pipe(Effect.catch(warn));
      yield* clearFailed(idle);
    }
    if (progress.enabled) yield* units.disable(idle).pipe(Effect.catch(warn));
    if (progress.stoppingOld && live !== undefined) {
      yield* units.start(live.color).pipe(Effect.catch(warn));
    }
  });

const newPlan = (
  release: Release,
  config: SwapConfig,
  live: ServingState | undefined,
): Plan => ({
  config,
  idle: live === undefined ? "blue" : otherColor(live.color),
  live,
  progress: {
    enabled: false,
    started: false,
    stoppingOld: false,
    switched: false,
  },
  release,
});

const execute = (plan: Plan) =>
  bringUp(plan).pipe(
    Effect.andThen(cutOver(plan)),
    Effect.timeoutOrElse({
      duration: plan.config.overallMs,
      orElse: () =>
        Effect.fail(new SwapTimeout({ message: "The swap ran out of time." })),
    }),
    Effect.onExit((exit) =>
      Exit.isSuccess(exit) ? Effect.void : rollback(plan),
    ),
  );

const run = (release: Release, config: SwapConfig) =>
  Effect.gen(function* () {
    const state = yield* readState(statePath(config.root));
    const live = Option.getOrUndefined(state);
    if (live?.release === release.directory) return liveOf(live);
    return yield* execute(newPlan(release, config, live));
  });

/**
 * Makes the release in `folder` the live one: starts the idle colour on it,
 * waits for its health check, switches the front proxy's upstream, lets the
 * old colour drain and stops it. A release that runs already changes nothing.
 * Any failure leaves the old colour live and the new one stopped.
 */
export const swap = (
  folder: string,
  config: SwapConfig,
): Effect.Effect<Live, SwapError, Health | Units> =>
  readRelease(folder).pipe(
    Effect.flatMap((release) =>
      withSwapLock(config.root, run(release, config)),
    ),
  );

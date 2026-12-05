import { dirname, join } from "node:path";

import { Config, Effect, FileSystem, type PlatformError } from "effect";

import { PROFILE_PATTERN } from "../host/index.js";

import { RemoteInstallError } from "./error.js";

/** The files a release before per-profile state kept in the machine's state home, and every profile now keeps in its own folder. */
export const UPDATER_FILES = {
  pause: "update-paused",
  policy: "update-policy",
  state: "update-state.json",
} as const;

/** The file a request creates beside the state to wake the updater; it never moves between folders. */
export const DOORBELL_FILE = "update-requested";

const DIRECTORY_MODE = 0o700;

/**
 * The machine's updater state home, `~/.local/state/maia`, where a release
 * before per-profile state kept every file. It never follows
 * `XDG_STATE_HOME`: a Node's unit points that variable at the profile's own
 * state, so a control Node's install job and the shell's `remote pause` would
 * otherwise read two different folders.
 */
const stateHomeOf = (userHome: string): string =>
  join(userHome, ".local", "state", "maia");

/** The folder of one profile's updater files: `~/.local/state/maia/profiles/<profile>`. */
export const updaterFolderOf = (userHome: string, profile: string): string =>
  join(stateHomeOf(userHome), "profiles", profile);

const blocked = (message: string) =>
  new RemoteInstallError({ code: "blocked", message });

const isAlreadyThere = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "AlreadyExists";

const isGone = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "NotFound";

/**
 * Moves one file of the old shared folder into the profile's folder, unless
 * the profile has its own: a hard link that fails on an existing name, then
 * the removal of the old name. So a profile's own file is never overwritten,
 * and a file moves once, to the first profile that asks for it.
 */
const moveOnce = (from: string, to: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.link(from, to).pipe(
      Effect.andThen(fileSystem.remove(from)),
      Effect.catchIf(
        (error) => isAlreadyThere(error) || isGone(error),
        () => Effect.void,
      ),
    ),
  );

/**
 * The folder of one profile's updater files, created private on first use.
 * The first time a profile asks for it, the update state, pause flag and
 * policy a release before this one kept in the machine's state home move into
 * it, each unless the profile has its own, so a pause or a `manual` policy
 * still holds after the upgrade. A move that breaks fails the caller, so an
 * old pause never reads as absent.
 */
export const updaterDirectoryOf = (
  profile: string,
): Effect.Effect<string, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (!PROFILE_PATTERN.test(profile)) {
      return yield* Effect.fail(blocked("The profile name is invalid."));
    }
    const fileSystem = yield* FileSystem.FileSystem;
    const userHome = yield* Config.String("HOME").pipe(Effect.orDie);
    const home = stateHomeOf(userHome);
    const folder = updaterFolderOf(userHome, profile);
    yield* fileSystem.makeDirectory(folder, {
      mode: DIRECTORY_MODE,
      recursive: true,
    });
    yield* Effect.forEach(
      Object.values(UPDATER_FILES),
      (name) => moveOnce(join(home, name), join(folder, name)),
      { discard: true },
    );
    return folder;
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        blocked(
          `The updater files of profile ${profile} could not be prepared in the Maia state folder (~/.local/state/maia/profiles).`,
        ),
      ),
    ),
  );

const REASON_LIMIT = 256;
const PAUSE_COMMAND = "maia-node remote resume";

/**
 * The flag file that pauses updates for one profile:
 * `~/.local/state/maia/profiles/<profile>/update-paused`, beside that
 * profile's update state.
 */
export const pauseFileOf = (
  profile: string,
): Effect.Effect<string, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.map(updaterDirectoryOf(profile), (folder) =>
    join(folder, UPDATER_FILES.pause),
  );

const failure = (message: string): RemoteInstallError =>
  new RemoteInstallError({ code: "step_failed", message });

/**
 * Fails with `paused` while the flag file exists. A flag the machine cannot
 * read also pauses: the switch fails closed.
 */
export const assertNotPaused = (
  file: string,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const paused = yield* fileSystem
      .exists(file)
      .pipe(Effect.orElseSucceed(() => true));
    if (!paused) return;
    const reason = yield* fileSystem
      .readFileString(file)
      .pipe(Effect.orElseSucceed(() => ""));
    return yield* Effect.fail(
      new RemoteInstallError({
        code: "paused",
        message: "Updates are paused on this machine.",
        ...(reason.trim() === "" ? {} : { detail: reason.trim() }),
        remedy: `${PAUSE_COMMAND} lifts the pause.`,
      }),
    );
  });

export const pauseUpdates = (
  file: string,
  reason: string,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.makeDirectory(dirname(file), { recursive: true });
    yield* fileSystem.writeFileString(file, reason.slice(0, REASON_LIMIT));
  }).pipe(
    Effect.mapError(() => failure("The pause flag could not be written.")),
  );

export const resumeUpdates = (
  file: string,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
    fileSystem.remove(file, { force: true }),
  ).pipe(
    Effect.mapError(() => failure("The pause flag could not be removed.")),
  );

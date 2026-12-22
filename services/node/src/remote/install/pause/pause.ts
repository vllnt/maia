import { dirname, join } from "node:path";

import { Config, Effect, FileSystem, type PlatformError } from "effect";

import { DEFAULT_INSTALL_PROFILE, PROFILE_PATTERN } from "../../host/index.js";
import { RemoteInstallError } from "../step/index.js";

/** The files of one profile's updater, in its own folder. */
export const UPDATER_FILES = {
  pause: "update-paused",
  policy: "update-policy",
  state: "update-state.json",
} as const;

/** The file a request creates beside the state to wake the updater. */
export const DOORBELL_FILE = "update-requested";

const DIRECTORY_MODE = 0o700;
const REASON_LIMIT = 256;
const PAUSE_COMMAND = "maia-node remote resume";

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

const userHome = Config.String("HOME").pipe(Effect.orDie);

const blocked = (message: string) =>
  new RemoteInstallError({ code: "blocked", message });

/**
 * The folder of one profile's updater files. Finding it reads and changes
 * nothing; the steps that write a file create the folder.
 */
export const updaterDirectoryOf = (
  profile: string,
): Effect.Effect<string, RemoteInstallError> =>
  PROFILE_PATTERN.test(profile)
    ? Effect.map(userHome, (home) => updaterFolderOf(home, profile))
    : Effect.fail(blocked("The profile name is invalid."));

/**
 * The machine-wide pause, `~/.local/state/maia/update-paused`: the flag of a
 * release before per-profile state. `maia-node remote pause` without
 * `--profile` sets it, and it stops every profile's updater and every install
 * job on this machine until `maia-node remote resume` removes it.
 */
export const machinePauseFile: Effect.Effect<string> = Effect.map(
  userHome,
  (home) => join(stateHomeOf(home), UPDATER_FILES.pause),
);

/** The flag file that pauses one profile's updates, beside that profile's update state. */
export const pauseFileOf = (
  profile: string,
): Effect.Effect<string, RemoteInstallError> =>
  Effect.map(updaterDirectoryOf(profile), (folder) =>
    join(folder, UPDATER_FILES.pause),
  );

/** Every flag that pauses one profile's updates: the machine's, then the profile's own. */
export const pauseFilesOf = (
  profile: string,
): Effect.Effect<readonly string[], RemoteInstallError> =>
  Effect.all([machinePauseFile, pauseFileOf(profile)]);

const isAlreadyThere = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "AlreadyExists";

const isGone = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "NotFound";

/**
 * Moves one file into the profile's folder unless the profile has its own: a
 * hard link that fails on an existing name, then the removal of the old name.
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
 * Moves the update state and policy a release before per-profile state kept
 * in the machine's state home into the folder of the `default` profile, each
 * unless that profile has its own, so a `manual` policy still holds after the
 * upgrade. Those files belong to the machine's own Node, so another profile,
 * such as a proof profile, starts with an empty folder and never takes them.
 * `maia-node remote update` alone calls it, for the profile it updates; a
 * read never moves a file. The pause flag stays in place, as the
 * machine-wide pause. A move that breaks fails the run.
 */
export const migrateUpdaterFiles = (
  profile: string,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const shared = stateHomeOf(yield* userHome);
    const folder = yield* updaterDirectoryOf(profile);
    yield* fileSystem.makeDirectory(folder, {
      mode: DIRECTORY_MODE,
      recursive: true,
    });
    if (profile !== DEFAULT_INSTALL_PROFILE) return;
    yield* Effect.forEach(
      [UPDATER_FILES.policy, UPDATER_FILES.state],
      (name) => moveOnce(join(shared, name), join(folder, name)),
      { discard: true },
    );
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        blocked(
          `The updater files of a release before this one could not move into the folder of profile ${profile} (~/.local/state/maia/profiles).`,
        ),
      ),
    ),
  );

const failure = (message: string): RemoteInstallError =>
  new RemoteInstallError({ code: "step_failed", message });

/**
 * Fails with `paused` while any of the flag files exists. A flag the machine
 * cannot read also pauses: the switch fails closed.
 */
export const assertNotPaused = (
  files: readonly string[] | string,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.forEach(
    typeof files === "string" ? [files] : files,
    assertFlagAbsent,
    { discard: true },
  );

const assertFlagAbsent = (file: string) =>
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
    yield* fileSystem.makeDirectory(dirname(file), {
      mode: DIRECTORY_MODE,
      recursive: true,
    });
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

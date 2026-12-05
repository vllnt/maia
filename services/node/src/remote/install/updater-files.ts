import { dirname, join } from "node:path";

import { Config, Effect, FileSystem } from "effect";

import { RemoteInstallError } from "./error.js";

const REASON_LIMIT = 256;
const PAUSE_COMMAND = "maia-node remote resume";

/**
 * The flag file that pauses updates from this machine:
 * `~/.local/state/maia/update-paused`. It never follows `XDG_STATE_HOME`: a
 * Node's unit points that variable at the profile's own state, so a control
 * Node's install job and the shell's `remote pause` would otherwise read two
 * different files.
 */
export const defaultPauseFile: Effect.Effect<string> = Config.String(
  "HOME",
).pipe(
  Effect.map((home) => join(home, ".local", "state", "maia", "update-paused")),
  Effect.orDie,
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

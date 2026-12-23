import { dirname, join } from "node:path";

import { Effect, FileSystem, Schema } from "effect";

import { RemoteInstallError, UPDATER_FILES } from "../../install/index.js";

import { writePrivateFile } from "./state.js";

/**
 * What the updater does with a release it finds. `automatic` installs it.
 * `notify` and `manual` install nothing by themselves and leave the release
 * for a person; the updater treats them alike, and they differ in what a
 * client shows.
 */
export const updatePolicySchema = Schema.Literals([
  "automatic",
  "notify",
  "manual",
]);

export type UpdatePolicy = typeof updatePolicySchema.Type;

/**
 * The policy the updater applies. `unreadable` marks a file the machine
 * cannot read or that holds anything but one policy word: the updater then
 * installs nothing, as `manual` would.
 */
export type PolicyReading = {
  readonly policy: UpdatePolicy;
  readonly unreadable?: true;
};

const AUTOMATIC: PolicyReading = { policy: "automatic" };
const UNREADABLE: PolicyReading = { policy: "manual", unreadable: true };

const decodePolicy = Schema.decodeUnknownEffect(updatePolicySchema);

/** Beside the update state, in the profile's updater folder, as the pause flag sits beside it. */
export const policyPathOf = (stateFile: string): string =>
  join(dirname(stateFile), UPDATER_FILES.policy);

/**
 * The policy in the file, `automatic` when there is no file. A file that
 * fails to open, or whose trimmed text is not a single policy word, reads as
 * `manual` and `unreadable`: the switch fails closed, as an unreadable pause
 * flag pauses.
 */
export const readPolicy = (
  file: string,
): Effect.Effect<PolicyReading, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (!(yield* fileSystem.exists(file))) return AUTOMATIC;
    const text = yield* fileSystem.readFileString(file);
    return { policy: yield* decodePolicy(text.trim()) };
  }).pipe(Effect.orElseSucceed(() => UNREADABLE));

/** Writes the one word atomically, readable by its owner alone. */
export const writePolicy = (
  file: string,
  policy: UpdatePolicy,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  writePrivateFile(file, policy).pipe(
    Effect.mapError(
      () =>
        new RemoteInstallError({
          code: "step_failed",
          message: "The update policy could not be written.",
        }),
    ),
  );

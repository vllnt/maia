import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { Data, Effect, Option, Schema } from "effect";

/** What the swap and the front proxy share: which colour is live, and the release it serves. */
const servingStateSchema = Schema.Struct({
  color: Schema.Literals(["blue", "green"]),
  /** The release folder that was live before this one; empty on the first deploy. */
  previous: Schema.String,
  /** The absolute release folder the live colour serves. */
  release: Schema.String,
  version: Schema.String,
});

export type ServingState = typeof servingStateSchema.Type;

const decodeState = Schema.decodeUnknownSync(
  Schema.fromJsonString(servingStateSchema),
);
const PRIVATE_FILE_MODE = 0o600;

/** The serving state fails to load or save. The message names no value of the file. */
export class StateError extends Data.TaggedError("StateError")<{
  readonly message: string;
}> {}

/** The file that names the live colour: the swap writes it and the front proxy reads it. */
export const statePath = (root: string): string => join(root, "upstream.json");

/**
 * The live state as the front proxy reads it, once per request: a missing or
 * unreadable file means none. A request that races a swap sees the old file
 * or the new one, never a part of either, because the swap replaces the file
 * by rename.
 */
export const readStateSync = (path: string): ServingState | undefined => {
  try {
    return decodeState(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
};

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** The live state as the swap reads it: none while nothing ever swapped in, a failure when the file has the wrong shape. */
export const readState = (
  path: string,
): Effect.Effect<Option.Option<ServingState>, StateError> =>
  Effect.tryPromise({
    catch: (error) => error,
    try: () => readFile(path, "utf8"),
  }).pipe(
    Effect.flatMap((text) =>
      Effect.try({
        catch: () =>
          new StateError({ message: "The serving state has the wrong shape." }),
        try: () => Option.some(decodeState(text)),
      }),
    ),
    Effect.catch((error) =>
      isMissing(error)
        ? Effect.succeed(Option.none())
        : Effect.fail(
            error instanceof StateError
              ? error
              : new StateError({ message: "The serving state is unreadable." }),
          ),
    ),
  );

/** Replaces the live state in one rename, so no reader sees a half-written file. */
export const writeState = (
  path: string,
  state: ServingState,
): Effect.Effect<void, StateError> =>
  Effect.tryPromise({
    catch: () =>
      new StateError({ message: "The serving state cannot be written." }),
    try: async () => {
      const temporary = `${path}.${String(process.pid)}.tmp`;
      await mkdir(dirname(path), { recursive: true });
      await writeFile(temporary, `${JSON.stringify(state)}\n`, {
        mode: PRIVATE_FILE_MODE,
      });
      await rename(temporary, path);
    },
  });

import { Effect, Option, Schema } from "effect";

import { MaiaClientError } from "../../request/index.js";
import { bridgeClientError } from "../transport/index.js";

/** The shell's folder chooser, as the host's `invoke` offers it; it takes no parameter. */
export type ShellFolderInvoke = (command: "folder_pick") => Promise<unknown>;

/**
 * The longest path the chooser answers, in characters: the Node's own bound
 * on a local path (`MAX_PATH_CHARACTERS` of the protocol).
 */
const MAX_FOLDER_PATH_CHARACTERS = 4096;

/** An absolute path with no NUL, as the shell answers it. */
const folderPath = Schema.String.check(
  Schema.isBetweenLength(1, MAX_FOLDER_PATH_CHARACTERS),
  Schema.isPattern(/^\/[^\0]*$/u),
);

/** The chooser's answer: the folder the person chose, or `null` when they cancelled. */
const answerSchema = Schema.Struct({ path: Schema.NullOr(folderPath) });

const decodeAnswer = Schema.decodeUnknownOption(answerSchema);

/** A refused chooser as the SDK's error: the host's bare string when the shell lacks the command. */
const folderClientError = (error: unknown): MaiaClientError =>
  typeof error === "string"
    ? new MaiaClientError(
        "invalid_request",
        "The shell does not offer a folder chooser.",
        { cause: error },
      )
    : bridgeClientError(error);

/**
 * The folder chooser as an Effect value. The page sets it no deadline: a
 * person takes their time, and the shell closes its chooser after a bound
 * of its own. `None` is a cancel; an answer that is not the whole record
 * fails with `invalid_response`.
 */
const shellFolder = {
  pick: (
    invoke: ShellFolderInvoke,
  ): Effect.Effect<Option.Option<string>, MaiaClientError> =>
    Effect.tryPromise({
      catch: folderClientError,
      try: () => invoke("folder_pick"),
    }).pipe(
      Effect.flatMap((answer) =>
        Option.match(decodeAnswer(answer), {
          onNone: () =>
            Effect.fail(
              new MaiaClientError(
                "invalid_response",
                "The shell answered the folder chooser with no folder record.",
                { cause: answer },
              ),
            ),
          onSome: ({ path }) => Effect.succeed(Option.fromNullishOr(path)),
        }),
      ),
    ),
};

/**
 * Asks the shell to show its folder chooser, through `folder_pick`, and
 * answers the absolute path the person chose, or `undefined` when they
 * cancelled. One chooser opens at a time: a second call while one is open
 * rejects with `saturated`. A shell without the command rejects with
 * `invalid_request`, as does one that denied this window or origin.
 *
 * @param invoke - The host's command call.
 * @returns The chosen folder's absolute path, or `undefined` on cancel.
 * @example
 * const path = await pickShellFolder(invoke);
 */
export const pickShellFolder = (
  invoke: ShellFolderInvoke,
): Promise<string | undefined> =>
  Effect.runPromise(
    Effect.map(shellFolder.pick(invoke), Option.getOrUndefined),
  );

import { Duration, Effect } from "effect";

import { MaiaClientError } from "../request/index.js";

import { bridgeClientError } from "./transport.js";

/** The native call takes an exact Session ID and resolves it on its own Node. */
export type ShellEditorInvoke = (
  command: "editor_open",
  parameters: { readonly sessionId: string },
) => Promise<unknown>;

/** Open the Session's owned worktree through the shell, when it offers the editor command. */
export const openShellEditor = (invoke: ShellEditorInvoke, sessionId: string) =>
  Effect.tryPromise({
    catch: bridgeClientError,
    try: () => invoke("editor_open", { sessionId }),
  }).pipe(
    Effect.flatMap((answer) =>
      answer === null
        ? Effect.void
        : Effect.fail(
            new MaiaClientError(
              "invalid_response",
              "The shell did not acknowledge the editor launch.",
            ),
          ),
    ),
    Effect.timeoutOrElse({
      duration: Duration.seconds(6),
      orElse: () =>
        Effect.fail(
          new MaiaClientError(
            "outcome_unknown",
            "The shell did not answer the editor launch.",
          ),
        ),
    }),
  );

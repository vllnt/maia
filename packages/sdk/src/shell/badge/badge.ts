import { Effect } from "effect";

import { MaiaClientError } from "../../request/index.js";
import { bridgeClientError } from "../transport/index.js";

/** The shell's app badge command, as the host's `invoke` offers it. */
export type ShellBadgeInvoke = (
  command: "shell_badge_set",
  parameters: { readonly count: number },
) => Promise<unknown>;

/** The largest count the shell takes; the page sends its own count up to it. */
export const MAX_SHELL_BADGE_COUNT = 9999;

/**
 * Shows `count` on the shell's app icon, through `shell_badge_set` (the
 * Dock on macOS); zero clears it. The page sends a whole count from zero to
 * `MAX_SHELL_BADGE_COUNT`, a larger one as that bound, and anything else is
 * `invalid_request` before the shell hears of it. A shell that denied
 * this window rejects with `invalid_request`, one without the command with
 * `transport_failure`.
 *
 * @param invoke - The host's command call.
 * @param count - The number of items that need the person.
 * @returns Resolves once the shell shows the count.
 * @example
 * await setShellBadge(invoke, 3);
 */
export const setShellBadge = (
  invoke: ShellBadgeInvoke,
  count: number,
): Promise<void> =>
  Effect.runPromise(
    Number.isSafeInteger(count) && count >= 0
      ? Effect.tryPromise({
          catch: bridgeClientError,
          try: () =>
            invoke("shell_badge_set", {
              count: Math.min(count, MAX_SHELL_BADGE_COUNT),
            }),
        }).pipe(Effect.asVoid)
      : Effect.fail(
          new MaiaClientError(
            "invalid_request",
            "A badge count is a whole number from zero.",
          ),
        ),
  );

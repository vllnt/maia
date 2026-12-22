import { isAbsolute } from "node:path";

import { Effect } from "effect";

import type { Health } from "../state/index.ts";

import { type Live, status, swap, type SwapConfig } from "./swap.ts";
import type { Units } from "./units.ts";

/** The exit codes of `maia-web-swap`: the caller (the updater) acts on these. */
export const EXIT = { busy: 75, failed: 1, ok: 0, usage: 2 } as const;

/** What the command prints and the code it ends with. */
export type CommandResult = {
  readonly code: number;
  /** `key=value` lines and nothing else. */
  readonly stdout: string;
};

const USAGE = "usage: maia-web-swap <release-dir> | maia-web-swap --status";

/** An absolute path with no control character, so a value never breaks the `key=value` lines. */
const isReleaseFolder = (argument: string): boolean =>
  isAbsolute(argument) && !/\p{Cc}/u.test(argument);

const lines = (live: Live): string =>
  `version=${live.version}\ncolor=${live.color}\nprevious=${live.previous}\n`;

/**
 * `maia-web-swap <release-dir>` and `maia-web-swap --status`. Exit 0 with the
 * live colour on standard output, 75 when another swap holds the lock, 2 for
 * arguments that match neither form and 1 for every other failure, always
 * with the old colour still live and the new one stopped. Standard output
 * carries `version=`, `color=` and `previous=` lines and nothing else.
 */
export const runCommand = (
  argv: readonly string[],
  config: SwapConfig,
): Effect.Effect<CommandResult, never, Health | Units> => {
  const [first, ...rest] = argv;
  if (first === undefined || rest.length > 0) return usage(config);
  if (first === "--status") {
    return status(config.root).pipe(Effect.match(outcome(config)));
  }
  if (!isReleaseFolder(first)) return usage(config);
  return swap(first, config).pipe(Effect.match(outcome(config)));
};

const usage = (config: SwapConfig) =>
  Effect.sync((): CommandResult => {
    config.report(USAGE);
    return { code: EXIT.usage, stdout: "" };
  });

const outcome = (config: SwapConfig) => ({
  onFailure: (error: {
    readonly _tag: string;
    readonly message?: string;
  }): CommandResult => {
    config.report(
      error._tag === "BusyError"
        ? "Another swap is running."
        : (error.message ?? `The swap failed: ${error._tag}.`),
    );
    return {
      code: error._tag === "BusyError" ? EXIT.busy : EXIT.failed,
      stdout: "",
    };
  },
  onSuccess: (live: Live): CommandResult => ({
    code: EXIT.ok,
    stdout: lines(live),
  }),
});

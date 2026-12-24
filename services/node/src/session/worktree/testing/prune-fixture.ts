import { stat } from "node:fs/promises";

import { Effect } from "effect";

export const setupCommand = ["/bin/sh", "setup.sh"];

export const teardownCommand = ["/bin/sh", "teardown.sh"];

/** The teardown leaves its mark in its scratch home, which outlives the worktree in these uncontained runs. */
export const marking = 'printf ran > "$HOME/teardown-ran.txt"\n';

/** How each Project command launched: its arguments and whether the worktree had no write access. */
export type Launch = {
  readonly arguments_: readonly string[];
  readonly readOnly: boolean;
};

export const present = (path: string) =>
  Effect.promise(() =>
    stat(path).then(
      () => true,
      () => false,
    ),
  );

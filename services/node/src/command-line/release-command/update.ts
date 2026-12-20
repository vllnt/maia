import { userInfo } from "node:os";

import { Effect } from "effect";

import { type ReleaseLayout, updateRelease } from "../../release/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import type { ReleaseCommandLine } from "./input/index.js";
import { envelope, type RootOverride } from "./result.js";

/** The signed-in user who runs this command. */
export const currentActor = Effect.try({
  catch: (error) =>
    makeNodeRuntimeError(
      "release_failed",
      `Could not look up the current user: ${String(error)}. Nothing was changed.`,
    ),
  try: () => {
    const { uid, username } = userInfo();
    return { name: username, uid };
  },
});

/** Runs `release update` for the signed-in user and wraps its result. */
export const updateResult = (
  layout: ReleaseLayout,
  command: Extract<ReleaseCommandLine, { command: "release-update" }>,
  options: RootOverride & { readonly platform: string },
) =>
  currentActor.pipe(
    Effect.flatMap((actor) =>
      updateRelease({
        actor,
        confirmation: command.confirmation,
        interpreter: process.execPath,
        layout,
        profile: command.profile,
        request: command.request,
        ...options,
      }),
    ),
    Effect.map((result) => envelope("release.update", result)),
  );

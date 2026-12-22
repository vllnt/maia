import {
  EXECUTOR_IDS,
  type SessionAdoptPreviewParameters,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { type DiscoveryServices, refused } from "../../sessions/index.js";
import { locateSession } from "../../sources/index.js";

const requireTarget = Effect.fn("Discovery.requireAdoptionTarget")(function* (
  services: DiscoveryServices,
  workspaceId: string,
) {
  const target = yield* services.database.readAdoptionTarget(workspaceId);
  if (target === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        "The Workspace was not found or has no ready primary checkout.",
      ),
    );
  return target;
});

/**
 * A request that names no Workspace takes the one ready Workspace whose
 * primary checkout is the session's own directory; none, or more than one,
 * refuses and asks for the Workspace by name.
 */
const workspaceAt = Effect.fn("Discovery.adoptionWorkspaceAt")(function* (
  services: DiscoveryServices,
  directory: string | undefined,
) {
  if (directory === undefined)
    return yield* Effect.fail(
      refused("The session's directory no longer exists."),
    );
  const [workspaceId, other] =
    yield* services.database.readAdoptionWorkspacesAt(directory);
  if (workspaceId === undefined || other !== undefined)
    return yield* Effect.fail(
      refused(
        `Maia found ${workspaceId === undefined ? "no" : "more than one"} ready Workspace whose primary checkout is ${directory}; name the Workspace (CLI: --workspace).`,
      ),
    );
  return workspaceId;
});

/** A `cwd` the caller names has to be the directory the runtime recorded, or its real path. */
export const requireRecordedCwd = (
  given: string | undefined,
  recorded: string,
  directory: string | undefined,
): Effect.Effect<void, NodeRuntimeError> =>
  given === undefined || given === recorded || given === directory
    ? Effect.void
    : Effect.fail(
        refused(
          `The runtime recorded this session in ${recorded}, not in ${given}.`,
        ),
      );

/** Whether the session ran in the Workspace checkout; Claude Code resumes from no other directory. */
export const originOf = (
  executor: SessionAdoptPreviewParameters["executor"],
  place: { readonly checkoutPath: string; readonly directory?: string },
): Effect.Effect<"original" | "relocated", NodeRuntimeError> => {
  if (place.directory === place.checkoutPath) return Effect.succeed("original");
  return executor === EXECUTOR_IDS.claudeCode
    ? Effect.fail(
        refused(
          `Claude Code resumes a session from its own directory, and this one ran outside the Workspace checkout ${place.checkoutPath}.`,
        ),
      )
    : Effect.succeed("relocated");
};

/**
 * The adopted Session runs in the Workspace's primary checkout, the one
 * directory whose identity Maia revalidates before every launch. Claude
 * Code resumes a session from its own directory and nowhere else. A `cwd`
 * the caller names has to be the directory the runtime recorded.
 */
export const placement = Effect.fn("Discovery.adoptionPlacement")(function* (
  services: DiscoveryServices,
  parameters: SessionAdoptPreviewParameters,
  cwd: string,
) {
  const location = yield* locateSession(services.fileSystem, cwd);
  yield* requireRecordedCwd(parameters.cwd, cwd, location.directory);
  const target = yield* requireTarget(
    services,
    parameters.workspaceId ??
      (yield* workspaceAt(services, location.directory)),
  );
  if (location.repository?.gitCommonDirectory !== target.gitCommonDirectory)
    return yield* Effect.fail(
      refused(
        location.orphaned
          ? "The session's directory no longer exists."
          : "The session ran in another repository than this Workspace; pick a Workspace of that repository.",
      ),
    );
  const origin = yield* originOf(parameters.executor, {
    checkoutPath: target.checkoutPath,
    directory: location.directory,
  });
  return { origin, target } as const;
});

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type ManagedProcess,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerWithAuthorizedSpawn,
} from "../../runtime/process/resource/contract/index.js";
import {
  makeTestProcessResourceManager,
  skillsAuthorizationForRequest,
} from "../../runtime/process/resource/index.js";
import { verifySkillsPackage } from "../../runtime/process/resource/launch/index.js";

type SkillsTestManagerOptions = {
  /** The launch fails with this error after the Skills checks, as the helper fails one it refuses. */
  readonly refusal?: NodeRuntimeError;
  /** Counts each start the manager admits. */
  readonly spawns?: { count: number };
  /** The tree cleanup reports `unknown` after the process ended. */
  readonly unknownCleanup?: boolean;
};

const notAuthorized = Effect.fail(
  makeNodeRuntimeError(
    "transport_failed",
    "The Skills launch is not authorized.",
  ),
);

const withUnknownCleanup = (process_: ManagedProcess): ManagedProcess =>
  process_.control === "process"
    ? {
        ...process_,
        terminate: process_.terminate.pipe(
          Effect.as({ reason: "cleanup_unknown", state: "unknown" } as const),
        ),
      }
    : process_;

/**
 * A process manager for tests. It applies the production Skills checks (the
 * exact request and the package identity), then runs the real process on the
 * test host. It carries no containment, so a test never claims one.
 */
export const makeSkillsTestManager = (
  options: SkillsTestManagerOptions = {},
): ProcessResourceManagerWithAuthorizedSpawn => {
  const { manager } = makeTestProcessResourceManager();
  const spawn = (
    request: ProcessResourceLaunchRequest,
    authorization?: ProcessLaunchAuthorization,
  ) => {
    const accepted = skillsAuthorizationForRequest(request, authorization);
    if (accepted === undefined) return notAuthorized;
    return verifySkillsPackage(accepted.artifact).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.flatMap(() => {
        if (options.spawns !== undefined) options.spawns.count += 1;
        return options.refusal === undefined
          ? manager.spawn(request)
          : Effect.fail(options.refusal);
      }),
      Effect.map((process_) =>
        options.unknownCleanup === true
          ? withUnknownCleanup(process_)
          : process_,
      ),
    );
  };
  return { ...manager, [processResourceManagerAuthorizedSpawn]: spawn };
};

import {
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
  type TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_METHOD,
  type TeamWorkspaceBootstrapApplyParameters,
  type TeamWorkspaceBootstrapApplyResult,
  type TeamWorkspaceBootstrapPreviewParameters,
  type TeamWorkspaceBootstrapPreviewResult,
} from "@maiaos/protocol";
import { Effect, Option, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  makeSaturatedError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

export type TeamWorkspaceBootstrapService = {
  readonly apply: (
    parameters: TeamWorkspaceBootstrapApplyParameters,
  ) => Effect.Effect<TeamWorkspaceBootstrapApplyResult, NodeRuntimeError>;
  readonly preview: (
    parameters: TeamWorkspaceBootstrapPreviewParameters,
  ) => Effect.Effect<TeamWorkspaceBootstrapPreviewResult, NodeRuntimeError>;
};

export type TeamWorkspaceRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | typeof TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD
      | typeof TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_METHOD;
  }
>;

export const refuseConcurrent =
  (lock: Semaphore.Semaphore) =>
  <TValue, TRequirements>(
    effect: Effect.Effect<TValue, NodeRuntimeError, TRequirements>,
  ): Effect.Effect<TValue, NodeRuntimeError, TRequirements> =>
    lock
      .withPermitsIfAvailable(1)(effect)
      .pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                makeSaturatedError(
                  "admission",
                  "Another bootstrap request is in progress.",
                ),
              ),
            onSome: Effect.succeed,
          }),
        ),
      );

export const executeTeamWorkspaceRequest = (
  service: TeamWorkspaceBootstrapService | undefined,
  request: TeamWorkspaceRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> => {
  if (service === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "bootstrap_authority_unavailable",
        "This Node does not compose the bootstrap service.",
      ),
    );
  return request.method === TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD
    ? service.apply(request.parameters)
    : service.preview(request.parameters);
};

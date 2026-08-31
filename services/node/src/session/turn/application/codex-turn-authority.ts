import { Effect } from "effect";

import { codexIntegrationRuntimePolicy } from "../../../integration-authorization/application.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors.js";
import type { AuthorizationProjection } from "../../../runtime/process/resource/integration-authorization/types.js";

import { hasTurnSourceCandidateTestAuthority } from "./source-candidate-authority.js";

export const exactCodexSessionAuthorization = (
  authorization: AuthorizationProjection | undefined,
): boolean =>
  authorization?.state === "active" &&
  authorization.ownerKinds.includes("codex-session") &&
  authorization.adapterVersion ===
    codexIntegrationRuntimePolicy.adapterVersion &&
  authorization.sandboxPolicyRevision ===
    codexIntegrationRuntimePolicy.sandboxPolicyRevision &&
  authorization.vouchPolicyRevision ===
    codexIntegrationRuntimePolicy.vouchPolicyRevision;

type CodexTurnAuthoritySource = {
  readonly database: {
    readonly showCodexIntegrationAuthorization?: () => Effect.Effect<
      | undefined
      | {
          readonly authorization: AuthorizationProjection;
        },
      NodeRuntimeError
    >;
  };
  readonly turnSourceCandidateTestAuthority?: unknown;
};

export const hasDurableCodexTurnAuthorization = Effect.fn(
  "Turn.hasDurableCodexAuthorization",
)(function* (source: CodexTurnAuthoritySource) {
  if (
    hasTurnSourceCandidateTestAuthority(source.turnSourceCandidateTestAuthority)
  ) {
    return true;
  }
  const show = source.database.showCodexIntegrationAuthorization;
  if (show === undefined) return false;
  const shown = yield* show();
  return exactCodexSessionAuthorization(shown?.authorization);
});

export const requireCodexTurnDispatchAuthority = Effect.fn(
  "Turn.requireCodexDispatchAuthority",
)(function* (source: CodexTurnAuthoritySource) {
  if (yield* hasDurableCodexTurnAuthorization(source)) return;
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      "Codex turns are not release-enabled by this node.",
    ),
  );
});

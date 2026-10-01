import type {
  VoiceOrchestratorContext,
  WorkspaceScope,
} from "@maiaos/client-core";

type VoiceAuthorityScope = Pick<
  VoiceOrchestratorContext["scope"],
  "contextRevision" | "workspaceId" | "workspaceRevision"
>;

type WorkspaceAuthorityScope = {
  readonly context: Pick<WorkspaceScope["context"], "contextRevision">;
  readonly workspace: Pick<WorkspaceScope["workspace"], "id" | "revision">;
};

export const voiceAuthorityMatchesWorkspaceScope = (
  authority: VoiceAuthorityScope,
  scope: WorkspaceAuthorityScope,
): boolean =>
  authority.workspaceId === scope.workspace.id &&
  authority.workspaceRevision === scope.workspace.revision &&
  authority.contextRevision === scope.context.contextRevision;

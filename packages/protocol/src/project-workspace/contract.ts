import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import type {
  WorkspaceCodeHostAccessShowResult,
  WorkspaceCodeHostIssuesListResult,
  WorkspaceCodeHostPullRequestsListResult,
} from "./code-host/index.js";
import {
  projectDiscoverParametersEffectSchema,
  projectDiscoverResultEffectSchema,
} from "./discover-effect-schema.js";
import {
  projectArchiveConfirmParametersEffectSchema,
  projectArchiveConfirmResultEffectSchema,
  projectArchivePreviewParametersEffectSchema,
  projectArchivePreviewResultEffectSchema,
  projectContextListParametersEffectSchema,
  projectContextListResultEffectSchema,
  projectContextNoteEffectSchema,
  projectContextRecordParametersEffectSchema,
  projectContextRecordResultEffectSchema,
  projectContextShowParametersEffectSchema,
  projectContextShowResultEffectSchema,
  projectCreateConfirmParametersEffectSchema,
  projectCreateConfirmResultEffectSchema,
  projectCreatePreviewParametersEffectSchema,
  projectCreatePreviewResultEffectSchema,
  projectEffectSchema,
  projectInstructionsChangeConfirmParametersEffectSchema,
  projectInstructionsChangeConfirmResultEffectSchema,
  projectInstructionsChangedEffectSchema,
  projectInstructionsChangePreviewParametersEffectSchema,
  projectInstructionsChangePreviewResultEffectSchema,
  projectInstructionsEffectSchema,
  projectInstructionsShowParametersEffectSchema,
  projectInstructionsShowResultEffectSchema,
  projectListParametersEffectSchema,
  projectListResultEffectSchema,
  projectRegisterParametersEffectSchema,
  projectRegisterResultEffectSchema,
  projectRenameConfirmParametersEffectSchema,
  projectRenameConfirmResultEffectSchema,
  projectRenamePreviewParametersEffectSchema,
  projectRenamePreviewResultEffectSchema,
  projectRestoreConfirmParametersEffectSchema,
  projectRestoreConfirmResultEffectSchema,
  projectRestorePreviewParametersEffectSchema,
  projectRestorePreviewResultEffectSchema,
  projectShowParametersEffectSchema,
  projectShowResultEffectSchema,
  repositoryEffectSchema,
  workspaceCheckoutEffectSchema,
  workspaceContextEffectSchema,
  workspaceContextShowParametersEffectSchema,
  workspaceContextShowResultEffectSchema,
  workspaceEffectSchema,
  workspaceListParametersEffectSchema,
  workspaceListResultEffectSchema,
  workspaceMembershipAttachParametersEffectSchema,
  workspaceMembershipAttachResultEffectSchema,
  workspaceMembershipEffectSchema,
  workspaceRepositoryAttachParametersEffectSchema,
  workspaceRepositoryAttachResultEffectSchema,
  workspaceSelectParametersEffectSchema,
  workspaceSelectResultEffectSchema,
  workspaceShowParametersEffectSchema,
  workspaceShowResultEffectSchema,
  workspaceSystemPromptInputEffectSchema,
  workspaceSystemPromptMemberEffectSchema,
} from "./effect-schema.js";
import type {
  WorkspaceBranchesListResult,
  WorkspaceCodeHostShowResult,
} from "./git/index.js";
import type {
  ProjectKnowledgeAddChunkResult,
  ProjectKnowledgeAddCommitResult,
  ProjectKnowledgeAddConfirmResult,
  ProjectKnowledgeAddPreviewResult,
  ProjectKnowledgeListResult,
  ProjectKnowledgeRemoveConfirmResult,
  ProjectKnowledgeRemovePreviewResult,
  ProjectKnowledgeSearchResult,
} from "./knowledge/index.js";

export const projectCreatePreviewParametersSchema = makeEffectRuntimeSchema(
  projectCreatePreviewParametersEffectSchema,
);
export type ProjectCreatePreviewParameters = InferRuntimeSchema<
  typeof projectCreatePreviewParametersSchema
>;
export const projectCreatePreviewResultSchema = makeEffectRuntimeSchema(
  projectCreatePreviewResultEffectSchema,
);
export type ProjectCreatePreviewResult = InferRuntimeSchema<
  typeof projectCreatePreviewResultSchema
>;
export const projectCreateConfirmParametersSchema = makeEffectRuntimeSchema(
  projectCreateConfirmParametersEffectSchema,
);
export type ProjectCreateConfirmParameters = InferRuntimeSchema<
  typeof projectCreateConfirmParametersSchema
>;
export const projectCreateConfirmResultSchema = makeEffectRuntimeSchema(
  projectCreateConfirmResultEffectSchema,
);
export type ProjectCreateConfirmResult = InferRuntimeSchema<
  typeof projectCreateConfirmResultSchema
>;
export const projectRenamePreviewParametersSchema = makeEffectRuntimeSchema(
  projectRenamePreviewParametersEffectSchema,
);
export type ProjectRenamePreviewParameters = InferRuntimeSchema<
  typeof projectRenamePreviewParametersSchema
>;
export const projectRenamePreviewResultSchema = makeEffectRuntimeSchema(
  projectRenamePreviewResultEffectSchema,
);
export type ProjectRenamePreviewResult = InferRuntimeSchema<
  typeof projectRenamePreviewResultSchema
>;
export const projectRenameConfirmParametersSchema = makeEffectRuntimeSchema(
  projectRenameConfirmParametersEffectSchema,
);
export type ProjectRenameConfirmParameters = InferRuntimeSchema<
  typeof projectRenameConfirmParametersSchema
>;
export const projectRenameConfirmResultSchema = makeEffectRuntimeSchema(
  projectRenameConfirmResultEffectSchema,
);
export type ProjectRenameConfirmResult = InferRuntimeSchema<
  typeof projectRenameConfirmResultSchema
>;

export const projectArchivePreviewParametersSchema = makeEffectRuntimeSchema(
  projectArchivePreviewParametersEffectSchema,
);
export type ProjectArchivePreviewParameters = InferRuntimeSchema<
  typeof projectArchivePreviewParametersSchema
>;
export const projectArchivePreviewResultSchema = makeEffectRuntimeSchema(
  projectArchivePreviewResultEffectSchema,
);
export type ProjectArchivePreviewResult = InferRuntimeSchema<
  typeof projectArchivePreviewResultSchema
>;
export const projectArchiveConfirmParametersSchema = makeEffectRuntimeSchema(
  projectArchiveConfirmParametersEffectSchema,
);
export type ProjectArchiveConfirmParameters = InferRuntimeSchema<
  typeof projectArchiveConfirmParametersSchema
>;
export const projectArchiveConfirmResultSchema = makeEffectRuntimeSchema(
  projectArchiveConfirmResultEffectSchema,
);
export type ProjectArchiveConfirmResult = InferRuntimeSchema<
  typeof projectArchiveConfirmResultSchema
>;
export const projectRestorePreviewParametersSchema = makeEffectRuntimeSchema(
  projectRestorePreviewParametersEffectSchema,
);
export type ProjectRestorePreviewParameters = InferRuntimeSchema<
  typeof projectRestorePreviewParametersSchema
>;
export const projectRestorePreviewResultSchema = makeEffectRuntimeSchema(
  projectRestorePreviewResultEffectSchema,
);
export type ProjectRestorePreviewResult = InferRuntimeSchema<
  typeof projectRestorePreviewResultSchema
>;
export const projectRestoreConfirmParametersSchema = makeEffectRuntimeSchema(
  projectRestoreConfirmParametersEffectSchema,
);
export type ProjectRestoreConfirmParameters = InferRuntimeSchema<
  typeof projectRestoreConfirmParametersSchema
>;
export const projectRestoreConfirmResultSchema = makeEffectRuntimeSchema(
  projectRestoreConfirmResultEffectSchema,
);
export type ProjectRestoreConfirmResult = InferRuntimeSchema<
  typeof projectRestoreConfirmResultSchema
>;

/**
 * The rename, archive and restore requests a Local Node accepts. The Local
 * Node request union names this one type, which keeps that file inside its
 * size cap.
 */
export type ProjectMetadataChangeRequest =
  | {
      readonly method: "project.archive.confirm";
      readonly parameters: ProjectArchiveConfirmParameters;
    }
  | {
      readonly method: "project.archive.preview";
      readonly parameters: ProjectArchivePreviewParameters;
    }
  | {
      readonly method: "project.rename.confirm";
      readonly parameters: ProjectRenameConfirmParameters;
    }
  | {
      readonly method: "project.rename.preview";
      readonly parameters: ProjectRenamePreviewParameters;
    }
  | {
      readonly method: "project.restore.confirm";
      readonly parameters: ProjectRestoreConfirmParameters;
    }
  | {
      readonly method: "project.restore.preview";
      readonly parameters: ProjectRestorePreviewParameters;
    };

export const projectSchema = makeEffectRuntimeSchema(projectEffectSchema);
export type Project = InferRuntimeSchema<typeof projectSchema>;

export const repositorySchema = makeEffectRuntimeSchema(repositoryEffectSchema);
export type Repository = InferRuntimeSchema<typeof repositorySchema>;

export const workspaceSchema = makeEffectRuntimeSchema(workspaceEffectSchema);
export type Workspace = InferRuntimeSchema<typeof workspaceSchema>;

export const workspaceCheckoutSchema = makeEffectRuntimeSchema(
  workspaceCheckoutEffectSchema,
);
export type WorkspaceCheckout = InferRuntimeSchema<
  typeof workspaceCheckoutSchema
>;

export const workspaceMembershipSchema = makeEffectRuntimeSchema(
  workspaceMembershipEffectSchema,
);
export type WorkspaceMembership = InferRuntimeSchema<
  typeof workspaceMembershipSchema
>;

export const workspaceSystemPromptMemberSchema = makeEffectRuntimeSchema(
  workspaceSystemPromptMemberEffectSchema,
);
export type WorkspaceSystemPromptMember = InferRuntimeSchema<
  typeof workspaceSystemPromptMemberSchema
>;

export const workspaceSystemPromptInputSchema = makeEffectRuntimeSchema(
  workspaceSystemPromptInputEffectSchema,
);
export type WorkspaceSystemPromptInput = InferRuntimeSchema<
  typeof workspaceSystemPromptInputSchema
>;

export const workspaceContextSchema = makeEffectRuntimeSchema(
  workspaceContextEffectSchema,
);
export type WorkspaceContext = InferRuntimeSchema<
  typeof workspaceContextSchema
>;

export const projectRegisterParametersSchema = makeEffectRuntimeSchema(
  projectRegisterParametersEffectSchema,
);
export type ProjectRegisterParameters = InferRuntimeSchema<
  typeof projectRegisterParametersSchema
>;

export const projectListParametersSchema = makeEffectRuntimeSchema(
  projectListParametersEffectSchema,
);
export type ProjectListParameters = InferRuntimeSchema<
  typeof projectListParametersSchema
>;

export const projectShowParametersSchema = makeEffectRuntimeSchema(
  projectShowParametersEffectSchema,
);
export type ProjectShowParameters = InferRuntimeSchema<
  typeof projectShowParametersSchema
>;

export const projectContextNoteSchema = makeEffectRuntimeSchema(
  projectContextNoteEffectSchema,
);
export type ProjectContextNote = InferRuntimeSchema<
  typeof projectContextNoteSchema
>;

export const projectContextRecordParametersSchema = makeEffectRuntimeSchema(
  projectContextRecordParametersEffectSchema,
);
export type ProjectContextRecordParameters = InferRuntimeSchema<
  typeof projectContextRecordParametersSchema
>;

export const projectContextListParametersSchema = makeEffectRuntimeSchema(
  projectContextListParametersEffectSchema,
);
export type ProjectContextListParameters = InferRuntimeSchema<
  typeof projectContextListParametersSchema
>;

export const projectContextShowParametersSchema = makeEffectRuntimeSchema(
  projectContextShowParametersEffectSchema,
);
export type ProjectContextShowParameters = InferRuntimeSchema<
  typeof projectContextShowParametersSchema
>;

export const workspaceContextShowParametersSchema = makeEffectRuntimeSchema(
  workspaceContextShowParametersEffectSchema,
);
export type WorkspaceContextShowParameters = InferRuntimeSchema<
  typeof workspaceContextShowParametersSchema
>;

export const workspaceListParametersSchema = makeEffectRuntimeSchema(
  workspaceListParametersEffectSchema,
);
export type WorkspaceListParameters = InferRuntimeSchema<
  typeof workspaceListParametersSchema
>;

export const workspaceShowParametersSchema = makeEffectRuntimeSchema(
  workspaceShowParametersEffectSchema,
);
export type WorkspaceShowParameters = InferRuntimeSchema<
  typeof workspaceShowParametersSchema
>;

export const workspaceMembershipAttachParametersSchema =
  makeEffectRuntimeSchema(workspaceMembershipAttachParametersEffectSchema);
export type WorkspaceMembershipAttachParameters = InferRuntimeSchema<
  typeof workspaceMembershipAttachParametersSchema
>;

export const workspaceSelectParametersSchema = makeEffectRuntimeSchema(
  workspaceSelectParametersEffectSchema,
);
export type WorkspaceSelectParameters = InferRuntimeSchema<
  typeof workspaceSelectParametersSchema
>;

export const workspaceRepositoryAttachParametersSchema =
  makeEffectRuntimeSchema(workspaceRepositoryAttachParametersEffectSchema);
export type WorkspaceRepositoryAttachParameters = InferRuntimeSchema<
  typeof workspaceRepositoryAttachParametersSchema
>;

export const projectRegisterResultSchema = makeEffectRuntimeSchema(
  projectRegisterResultEffectSchema,
);
export type ProjectRegisterResult = InferRuntimeSchema<
  typeof projectRegisterResultSchema
>;

export const projectListResultSchema = makeEffectRuntimeSchema(
  projectListResultEffectSchema,
);
export type ProjectListResult = InferRuntimeSchema<
  typeof projectListResultSchema
>;

export const projectShowResultSchema = makeEffectRuntimeSchema(
  projectShowResultEffectSchema,
);
export type ProjectShowResult = InferRuntimeSchema<
  typeof projectShowResultSchema
>;

export const projectContextRecordResultSchema = makeEffectRuntimeSchema(
  projectContextRecordResultEffectSchema,
);
export type ProjectContextRecordResult = InferRuntimeSchema<
  typeof projectContextRecordResultSchema
>;

export const projectContextListResultSchema = makeEffectRuntimeSchema(
  projectContextListResultEffectSchema,
);
export type ProjectContextListResult = InferRuntimeSchema<
  typeof projectContextListResultSchema
>;

export const projectContextShowResultSchema = makeEffectRuntimeSchema(
  projectContextShowResultEffectSchema,
);
export type ProjectContextShowResult = InferRuntimeSchema<
  typeof projectContextShowResultSchema
>;

export const workspaceContextShowResultSchema = makeEffectRuntimeSchema(
  workspaceContextShowResultEffectSchema,
);
export type WorkspaceContextShowResult = InferRuntimeSchema<
  typeof workspaceContextShowResultSchema
>;

export const workspaceListResultSchema = makeEffectRuntimeSchema(
  workspaceListResultEffectSchema,
);
export type WorkspaceListResult = InferRuntimeSchema<
  typeof workspaceListResultSchema
>;

export const workspaceShowResultSchema = makeEffectRuntimeSchema(
  workspaceShowResultEffectSchema,
);
export type WorkspaceShowResult = InferRuntimeSchema<
  typeof workspaceShowResultSchema
>;

export const workspaceMembershipAttachResultSchema = makeEffectRuntimeSchema(
  workspaceMembershipAttachResultEffectSchema,
);
export type WorkspaceMembershipAttachResult = InferRuntimeSchema<
  typeof workspaceMembershipAttachResultSchema
>;

export const workspaceSelectResultSchema = makeEffectRuntimeSchema(
  workspaceSelectResultEffectSchema,
);
export type WorkspaceSelectResult = InferRuntimeSchema<
  typeof workspaceSelectResultSchema
>;

export const workspaceRepositoryAttachResultSchema = makeEffectRuntimeSchema(
  workspaceRepositoryAttachResultEffectSchema,
);
export type WorkspaceRepositoryAttachResult = InferRuntimeSchema<
  typeof workspaceRepositoryAttachResultSchema
>;

export const projectInstructionsSchema = makeEffectRuntimeSchema(
  projectInstructionsEffectSchema,
);
export type ProjectInstructions = InferRuntimeSchema<
  typeof projectInstructionsSchema
>;
export const projectInstructionsShowParametersSchema = makeEffectRuntimeSchema(
  projectInstructionsShowParametersEffectSchema,
);
export type ProjectInstructionsShowParameters = InferRuntimeSchema<
  typeof projectInstructionsShowParametersSchema
>;
export const projectInstructionsShowResultSchema = makeEffectRuntimeSchema(
  projectInstructionsShowResultEffectSchema,
);
export type ProjectInstructionsShowResult = InferRuntimeSchema<
  typeof projectInstructionsShowResultSchema
>;
export const projectInstructionsChangePreviewParametersSchema =
  makeEffectRuntimeSchema(
    projectInstructionsChangePreviewParametersEffectSchema,
  );
export type ProjectInstructionsChangePreviewParameters = InferRuntimeSchema<
  typeof projectInstructionsChangePreviewParametersSchema
>;
export const projectInstructionsChangePreviewResultSchema =
  makeEffectRuntimeSchema(projectInstructionsChangePreviewResultEffectSchema);
export type ProjectInstructionsChangePreviewResult = InferRuntimeSchema<
  typeof projectInstructionsChangePreviewResultSchema
>;
export const projectInstructionsChangeConfirmParametersSchema =
  makeEffectRuntimeSchema(
    projectInstructionsChangeConfirmParametersEffectSchema,
  );
export type ProjectInstructionsChangeConfirmParameters = InferRuntimeSchema<
  typeof projectInstructionsChangeConfirmParametersSchema
>;
export const projectInstructionsChangeConfirmResultSchema =
  makeEffectRuntimeSchema(projectInstructionsChangeConfirmResultEffectSchema);
export type ProjectInstructionsChangeConfirmResult = InferRuntimeSchema<
  typeof projectInstructionsChangeConfirmResultSchema
>;
export const projectInstructionsChangedSchema = makeEffectRuntimeSchema(
  projectInstructionsChangedEffectSchema,
);
export type ProjectInstructionsChanged = InferRuntimeSchema<
  typeof projectInstructionsChangedSchema
>;

export const projectDiscoverParametersSchema = makeEffectRuntimeSchema(
  projectDiscoverParametersEffectSchema,
);
export type ProjectDiscoverParameters = InferRuntimeSchema<
  typeof projectDiscoverParametersSchema
>;
export const projectDiscoverResultSchema = makeEffectRuntimeSchema(
  projectDiscoverResultEffectSchema,
);
export type ProjectDiscoverResult = InferRuntimeSchema<
  typeof projectDiscoverResultSchema
>;

export type WorkspaceContextOperationResult =
  | WorkspaceContextShowResult
  | WorkspaceMembershipAttachResult
  | WorkspaceSelectResult;

export type ProjectWorkspaceResult =
  | ProjectArchiveConfirmResult
  | ProjectArchivePreviewResult
  | ProjectContextListResult
  | ProjectContextRecordResult
  | ProjectContextShowResult
  | ProjectCreateConfirmResult
  | ProjectCreatePreviewResult
  | ProjectDiscoverResult
  | ProjectInstructionsChangeConfirmResult
  | ProjectInstructionsChangePreviewResult
  | ProjectInstructionsShowResult
  | ProjectKnowledgeAddChunkResult
  | ProjectKnowledgeAddCommitResult
  | ProjectKnowledgeAddConfirmResult
  | ProjectKnowledgeAddPreviewResult
  | ProjectKnowledgeListResult
  | ProjectKnowledgeRemoveConfirmResult
  | ProjectKnowledgeRemovePreviewResult
  | ProjectKnowledgeSearchResult
  | ProjectListResult
  | ProjectRegisterResult
  | ProjectRenameConfirmResult
  | ProjectRenamePreviewResult
  | ProjectRestoreConfirmResult
  | ProjectRestorePreviewResult
  | ProjectShowResult
  | WorkspaceBranchesListResult
  | WorkspaceCodeHostAccessShowResult
  | WorkspaceCodeHostIssuesListResult
  | WorkspaceCodeHostPullRequestsListResult
  | WorkspaceCodeHostShowResult
  | WorkspaceContextOperationResult
  | WorkspaceListResult
  | WorkspaceRepositoryAttachResult
  | WorkspaceShowResult;

export type { CommandReceipt } from "../command-receipt/index.js";
export {
  DEFAULT_PROJECT_KNOWLEDGE_SEARCH_HITS,
  KNOWN_CODE_HOSTS,
  MAX_CODE_HOST_LIST_PAGE,
  MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES,
  MAX_PROJECT_CONTEXT_NOTES_PER_PROJECT,
  MAX_PROJECT_INSTRUCTIONS_BYTES,
  MAX_PROJECT_KNOWLEDGE_BYTES,
  MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILE_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILES,
  MAX_PROJECT_KNOWLEDGE_SEARCH_HITS,
  MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES,
  MAX_WORKSPACE_MEMBERSHIPS,
  MIN_PROJECT_KNOWLEDGE_TERM_CHARACTERS,
  PROJECT_CONTEXT_NOTE_SCHEMA_VERSION,
  PROJECT_INSTRUCTIONS_AGGREGATE_TYPE,
  PROJECT_KNOWLEDGE_CONTEXT_BYTES,
  PROJECT_SCHEMA_VERSION,
  REPOSITORY_SCHEMA_VERSION,
  WORKSPACE_CHECKOUT_SCHEMA_VERSION,
  WORKSPACE_CONTEXT_SCHEMA_VERSION,
  WORKSPACE_SCHEMA_VERSION,
  WORKSPACE_SYSTEM_PROMPT_INPUT_SCHEMA_VERSION,
} from "./policy/index.js";

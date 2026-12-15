import type {
  ProjectArchiveConfirmParameters,
  ProjectArchiveConfirmResult,
  ProjectArchivePreviewParameters,
  ProjectArchivePreviewResult,
  ProjectContextListParameters,
  ProjectContextListResult,
  ProjectContextRecordParameters,
  ProjectContextRecordResult,
  ProjectContextShowParameters,
  ProjectContextShowResult,
  ProjectCreateConfirmParameters,
  ProjectCreateConfirmResult,
  ProjectCreatePreviewParameters,
  ProjectCreatePreviewResult,
  ProjectDiscoverParameters,
  ProjectDiscoverResult,
  ProjectInstructionsChangeConfirmParameters,
  ProjectInstructionsChangeConfirmResult,
  ProjectInstructionsChangePreviewParameters,
  ProjectInstructionsChangePreviewResult,
  ProjectInstructionsShowParameters,
  ProjectInstructionsShowResult,
  ProjectListParameters,
  ProjectListResult,
  ProjectRegisterParameters,
  ProjectRegisterResult,
  ProjectRenameConfirmParameters,
  ProjectRenameConfirmResult,
  ProjectRenamePreviewParameters,
  ProjectRenamePreviewResult,
  ProjectRestoreConfirmParameters,
  ProjectRestoreConfirmResult,
  ProjectRestorePreviewParameters,
  ProjectRestorePreviewResult,
  ProjectShowParameters,
  ProjectShowResult,
  WorkspaceCodeHostAccessShowParameters,
  WorkspaceCodeHostAccessShowResult,
  WorkspaceCodeHostIssuesListParameters,
  WorkspaceCodeHostIssuesListResult,
  WorkspaceCodeHostPullRequestsListParameters,
  WorkspaceCodeHostPullRequestsListResult,
  WorkspaceContextShowParameters,
  WorkspaceContextShowResult,
  WorkspaceListParameters,
  WorkspaceListResult,
  WorkspaceMembershipAttachParameters,
  WorkspaceMembershipAttachResult,
  WorkspaceRepositoryAttachParameters,
  WorkspaceRepositoryAttachResult,
  WorkspaceSelectParameters,
  WorkspaceSelectResult,
  WorkspaceShowParameters,
  WorkspaceShowResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeProjectWorkspaceOperations } from "./effect.js";

export type ProjectWorkspaceClient = {
  readonly attachWorkspaceMembership: (
    parameters: WorkspaceMembershipAttachParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceMembershipAttachResult>;
  readonly attachWorkspaceRepository: (
    parameters: WorkspaceRepositoryAttachParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceRepositoryAttachResult>;
  readonly confirmProjectArchive: (
    parameters: ProjectArchiveConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectArchiveConfirmResult>;
  readonly confirmProjectCreate: (
    parameters: ProjectCreateConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectCreateConfirmResult>;
  readonly confirmProjectInstructionsChange: (
    parameters: ProjectInstructionsChangeConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectInstructionsChangeConfirmResult>;
  readonly confirmProjectRename: (
    parameters: ProjectRenameConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectRenameConfirmResult>;
  readonly confirmProjectRestore: (
    parameters: ProjectRestoreConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectRestoreConfirmResult>;
  readonly discoverProjects: (
    parameters: ProjectDiscoverParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectDiscoverResult>;
  readonly listProjectContext: (
    parameters: ProjectContextListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectContextListResult>;
  readonly listProjects: (
    parameters: ProjectListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectListResult>;
  readonly listWorkspaceCodeHostIssues: (
    parameters: WorkspaceCodeHostIssuesListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceCodeHostIssuesListResult>;
  readonly listWorkspaceCodeHostPullRequests: (
    parameters: WorkspaceCodeHostPullRequestsListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceCodeHostPullRequestsListResult>;
  readonly listWorkspaces: (
    parameters: WorkspaceListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceListResult>;
  readonly previewProjectArchive: (
    parameters: ProjectArchivePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectArchivePreviewResult>;
  readonly previewProjectCreate: (
    parameters: ProjectCreatePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectCreatePreviewResult>;
  readonly previewProjectInstructionsChange: (
    parameters: ProjectInstructionsChangePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectInstructionsChangePreviewResult>;
  readonly previewProjectRename: (
    parameters: ProjectRenamePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectRenamePreviewResult>;
  readonly previewProjectRestore: (
    parameters: ProjectRestorePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectRestorePreviewResult>;
  readonly recordProjectContext: (
    parameters: ProjectContextRecordParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectContextRecordResult>;
  readonly registerProject: (
    parameters: ProjectRegisterParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectRegisterResult>;
  readonly selectWorkspace: (
    parameters: WorkspaceSelectParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceSelectResult>;
  readonly showProject: (
    parameters: ProjectShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectShowResult>;
  readonly showProjectContext: (
    parameters: ProjectContextShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectContextShowResult>;
  readonly showProjectInstructions: (
    parameters: ProjectInstructionsShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectInstructionsShowResult>;
  readonly showWorkspace: (
    parameters: WorkspaceShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceShowResult>;
  readonly showWorkspaceCodeHostAccess: (
    parameters: WorkspaceCodeHostAccessShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceCodeHostAccessShowResult>;
  readonly showWorkspaceContext: (
    parameters: WorkspaceContextShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceContextShowResult>;
};

export type InvalidProjectWorkspaceResponse = () => never;

export const makeProjectWorkspaceClient = (
  request: LocalNodeRequester,
  invalidResponse: InvalidProjectWorkspaceResponse,
): ProjectWorkspaceClient =>
  toPromiseClient<ProjectWorkspaceClient>(
    makeProjectWorkspaceOperations(
      fromPromiseRequester(request),
      invalidResponse,
    ),
  );

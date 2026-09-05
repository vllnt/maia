import {
  type ProjectListParameters,
  type ProjectListResult,
  projectListResultSchema,
  type ProjectRegisterParameters,
  type ProjectRegisterResult,
  projectRegisterResultSchema,
  type ProjectShowParameters,
  type ProjectShowResult,
  projectShowResultSchema,
  type WorkspaceContextShowParameters,
  type WorkspaceContextShowResult,
  workspaceContextShowResultSchema,
  type WorkspaceListParameters,
  type WorkspaceListResult,
  workspaceListResultSchema,
  type WorkspaceMembershipAttachParameters,
  type WorkspaceMembershipAttachResult,
  workspaceMembershipAttachResultSchema,
  type WorkspaceRepositoryAttachParameters,
  type WorkspaceRepositoryAttachResult,
  workspaceRepositoryAttachResultSchema,
  type WorkspaceSelectParameters,
  type WorkspaceSelectResult,
  workspaceSelectResultSchema,
  type WorkspaceShowParameters,
  type WorkspaceShowResult,
  workspaceShowResultSchema,
} from "@maiaos/protocol";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "./request-options.js";

export type ProjectWorkspaceClient = {
  readonly attachWorkspaceMembership: (
    parameters: WorkspaceMembershipAttachParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceMembershipAttachResult>;
  readonly attachWorkspaceRepository: (
    parameters: WorkspaceRepositoryAttachParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceRepositoryAttachResult>;
  readonly listProjects: (
    parameters: ProjectListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectListResult>;
  readonly listWorkspaces: (
    parameters: WorkspaceListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceListResult>;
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
  readonly showWorkspace: (
    parameters: WorkspaceShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceShowResult>;
  readonly showWorkspaceContext: (
    parameters: WorkspaceContextShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceContextShowResult>;
};

export type InvalidProjectWorkspaceResponse = () => never;

type ProjectWorkspaceRequestContext = {
  readonly invalidResponse: InvalidProjectWorkspaceResponse;
  readonly request: LocalNodeRequester;
};

const requestWorkspaceMembershipAttach = async (
  context: ProjectWorkspaceRequestContext,
  parameters: WorkspaceMembershipAttachParameters,
  options: LocalNodeRequestOptions,
): Promise<WorkspaceMembershipAttachResult> => {
  const result = await context.request(
    { method: "workspace.membership.attach", parameters },
    workspaceMembershipAttachResultSchema,
    options,
  );
  return result.receipt.commandId === parameters.commandId &&
    result.workspace.id === parameters.workspaceId &&
    result.membership.workspaceId === parameters.workspaceId &&
    result.membership.projectId === parameters.projectId &&
    result.membership.repositoryId === parameters.repositoryId
    ? result
    : context.invalidResponse();
};

const requestWorkspaceSelect = async (
  context: ProjectWorkspaceRequestContext,
  parameters: WorkspaceSelectParameters,
  options: LocalNodeRequestOptions,
): Promise<WorkspaceSelectResult> => {
  const result = await context.request(
    { method: "workspace.select", parameters },
    workspaceSelectResultSchema,
    options,
  );
  return result.receipt.commandId === parameters.commandId &&
    result.workspace.id === parameters.workspaceId &&
    result.context.systemPromptInput.focus.projectId === parameters.projectId &&
    result.context.systemPromptInput.focus.repositoryId ===
      parameters.repositoryId
    ? result
    : context.invalidResponse();
};

const makeProjectOperations = (request: LocalNodeRequester) => ({
  listProjects: (
    parameters: ProjectListParameters,
    options: LocalNodeRequestOptions,
  ) =>
    request(
      { method: "project.list", parameters },
      projectListResultSchema,
      options,
    ),
  registerProject: (
    parameters: ProjectRegisterParameters,
    options: LocalNodeRequestOptions,
  ) =>
    request(
      { method: "project.register", parameters },
      projectRegisterResultSchema,
      options,
    ),
  showProject: (
    parameters: ProjectShowParameters,
    options: LocalNodeRequestOptions,
  ) =>
    request(
      { method: "project.show", parameters },
      projectShowResultSchema,
      options,
    ),
});

const makeWorkspaceReadOperations = (request: LocalNodeRequester) => ({
  listWorkspaces: (
    parameters: WorkspaceListParameters,
    options: LocalNodeRequestOptions,
  ) =>
    request(
      { method: "workspace.list", parameters },
      workspaceListResultSchema,
      options,
    ),
  showWorkspace: (
    parameters: WorkspaceShowParameters,
    options: LocalNodeRequestOptions,
  ) =>
    request(
      { method: "workspace.show", parameters },
      workspaceShowResultSchema,
      options,
    ),
  showWorkspaceContext: (
    parameters: WorkspaceContextShowParameters,
    options: LocalNodeRequestOptions,
  ) =>
    request(
      { method: "workspace.context.show", parameters },
      workspaceContextShowResultSchema,
      options,
    ),
});

const makeWorkspaceMutationOperations = (
  context: ProjectWorkspaceRequestContext,
) => ({
  attachWorkspaceMembership: (
    parameters: WorkspaceMembershipAttachParameters,
    options: LocalNodeRequestOptions,
  ) => requestWorkspaceMembershipAttach(context, parameters, options),
  attachWorkspaceRepository: (
    parameters: WorkspaceRepositoryAttachParameters,
    options: LocalNodeRequestOptions,
  ) =>
    context.request(
      { method: "workspace.repository.attach", parameters },
      workspaceRepositoryAttachResultSchema,
      options,
    ),
  selectWorkspace: (
    parameters: WorkspaceSelectParameters,
    options: LocalNodeRequestOptions,
  ) => requestWorkspaceSelect(context, parameters, options),
});

export const makeProjectWorkspaceClient = (
  request: LocalNodeRequester,
  invalidResponse: InvalidProjectWorkspaceResponse,
): ProjectWorkspaceClient => {
  const context = { invalidResponse, request };
  return {
    ...makeProjectOperations(request),
    ...makeWorkspaceReadOperations(request),
    ...makeWorkspaceMutationOperations(context),
  };
};

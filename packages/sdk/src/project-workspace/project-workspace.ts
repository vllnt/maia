import {
  type ProjectContextListParameters,
  type ProjectContextListResult,
  projectContextListResultSchema,
  type ProjectContextRecordParameters,
  type ProjectContextRecordResult,
  projectContextRecordResultSchema,
  type ProjectContextShowParameters,
  type ProjectContextShowResult,
  projectContextShowResultSchema,
  type ProjectCreateConfirmParameters,
  type ProjectCreateConfirmResult,
  projectCreateConfirmResultSchema,
  type ProjectCreatePreviewParameters,
  type ProjectCreatePreviewResult,
  projectCreatePreviewResultSchema,
  type ProjectListParameters,
  type ProjectListResult,
  projectListResultSchema,
  type ProjectRegisterParameters,
  type ProjectRegisterResult,
  projectRegisterResultSchema,
  type ProjectRenameConfirmParameters,
  type ProjectRenameConfirmResult,
  projectRenameConfirmResultSchema,
  type ProjectRenamePreviewParameters,
  type ProjectRenamePreviewResult,
  projectRenamePreviewResultSchema,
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
} from "../request/index.js";
import { verifiedMutation } from "../request/index.js";

export type ProjectWorkspaceClient = {
  readonly attachWorkspaceMembership: (
    parameters: WorkspaceMembershipAttachParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceMembershipAttachResult>;
  readonly attachWorkspaceRepository: (
    parameters: WorkspaceRepositoryAttachParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceRepositoryAttachResult>;
  readonly confirmProjectCreate: (
    parameters: ProjectCreateConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectCreateConfirmResult>;
  readonly confirmProjectRename: (
    parameters: ProjectRenameConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectRenameConfirmResult>;
  readonly listProjectContext: (
    parameters: ProjectContextListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectContextListResult>;
  readonly listProjects: (
    parameters: ProjectListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectListResult>;
  readonly listWorkspaces: (
    parameters: WorkspaceListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WorkspaceListResult>;
  readonly previewProjectCreate: (
    parameters: ProjectCreatePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectCreatePreviewResult>;
  readonly previewProjectRename: (
    parameters: ProjectRenamePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectRenamePreviewResult>;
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

const requestProjectContextRecord = async (
  context: ProjectWorkspaceRequestContext,
  parameters: ProjectContextRecordParameters,
  options: LocalNodeRequestOptions,
): Promise<ProjectContextRecordResult> => {
  const result = await context.request(
    { method: "project.context.record", parameters },
    projectContextRecordResultSchema,
    options,
  );
  return result.receipt.commandId === parameters.commandId &&
    result.note.body === parameters.body &&
    result.note.projectId === parameters.projectId &&
    result.note.attribution === parameters.attribution
    ? result
    : context.invalidResponse();
};

const makeProjectOperations = (
  context: ProjectWorkspaceRequestContext,
): Pick<
  ProjectWorkspaceClient,
  "listProjects" | "registerProject" | "showProject"
> => ({
  listProjects: (parameters, options) =>
    context.request(
      { method: "project.list", parameters },
      projectListResultSchema,
      options,
    ),
  registerProject: (parameters, options) =>
    context.request(
      { method: "project.register", parameters },
      projectRegisterResultSchema,
      options,
    ),
  showProject: (parameters, options) =>
    context.request(
      { method: "project.show", parameters },
      projectShowResultSchema,
      options,
    ),
});
const makeProjectContextOperations = (
  context: ProjectWorkspaceRequestContext,
): Pick<
  ProjectWorkspaceClient,
  "listProjectContext" | "recordProjectContext" | "showProjectContext"
> => ({
  listProjectContext: (parameters, options) =>
    context.request(
      { method: "project.context.list", parameters },
      projectContextListResultSchema,
      options,
    ),
  recordProjectContext: (parameters, options) =>
    requestProjectContextRecord(context, parameters, options),
  showProjectContext: (parameters, options) =>
    context.request(
      { method: "project.context.show", parameters },
      projectContextShowResultSchema,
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

const makeProjectCreatePreview = (
  context: ProjectWorkspaceRequestContext,
): Pick<ProjectWorkspaceClient, "previewProjectCreate"> => ({
  previewProjectCreate: (parameters, options) =>
    context.request(
      { method: "project.create.preview", parameters },
      {
        parse: (value) => {
          const result = projectCreatePreviewResultSchema.parse(value);
          return result.commandId === parameters.commandId &&
            result.name === parameters.name.trim() &&
            result.containerId === parameters.containerId &&
            result.expectedContainerRevision ===
              parameters.expectedContainerRevision
            ? result
            : context.invalidResponse();
        },
      },
      options,
    ),
});
const makeProjectRenamePreview = (
  context: ProjectWorkspaceRequestContext,
): Pick<ProjectWorkspaceClient, "previewProjectRename"> => ({
  previewProjectRename: (parameters, options) =>
    context.request(
      { method: "project.rename.preview", parameters },
      {
        parse: (value) => {
          const result = projectRenamePreviewResultSchema.parse(value);
          return result.commandId === parameters.commandId &&
            result.name === parameters.name.trim() &&
            result.containerId === parameters.containerId &&
            result.projectId === parameters.projectId &&
            result.expectedRevision === parameters.expectedRevision
            ? result
            : context.invalidResponse();
        },
      },
      options,
    ),
});
const makeProjectCreateConfirmation = (
  context: ProjectWorkspaceRequestContext,
): Pick<ProjectWorkspaceClient, "confirmProjectCreate"> => ({
  confirmProjectCreate: (parameters, options) =>
    context.request(
      { method: "project.create.confirm", parameters },
      {
        parse: (value) => {
          const result = projectCreateConfirmResultSchema.parse(value);
          return result.commandId === parameters.commandId &&
            result.project.name === parameters.name.trim() &&
            result.inputDigest === parameters.inputDigest &&
            result.containerId === parameters.containerId &&
            result.expectedContainerRevision ===
              parameters.expectedContainerRevision
            ? result
            : context.invalidResponse();
        },
      },
      options,
    ),
});
const makeProjectRenameConfirmation = (
  context: ProjectWorkspaceRequestContext,
): Pick<ProjectWorkspaceClient, "confirmProjectRename"> => ({
  confirmProjectRename: (parameters, options) =>
    context.request(
      { method: "project.rename.confirm", parameters },
      {
        parse: (value) => {
          const result = projectRenameConfirmResultSchema.parse(value);
          return result.commandId === parameters.commandId &&
            result.project.name === parameters.name.trim() &&
            result.inputDigest === parameters.inputDigest &&
            result.containerId === parameters.containerId &&
            result.project.id === parameters.projectId &&
            result.expectedRevision === parameters.expectedRevision
            ? result
            : context.invalidResponse();
        },
      },
      options,
    ),
});

export const makeProjectWorkspaceClient = (
  request: LocalNodeRequester,
  invalidResponse: InvalidProjectWorkspaceResponse,
): ProjectWorkspaceClient => {
  const context = { invalidResponse, request };
  const confirmationContext: ProjectWorkspaceRequestContext = {
    invalidResponse,
    request: (payload, output, options) =>
      verifiedMutation(() => request(payload, output, options), options),
  };
  return {
    ...makeProjectCreatePreview(context),
    ...makeProjectRenamePreview(context),
    ...makeProjectCreateConfirmation(confirmationContext),
    ...makeProjectRenameConfirmation(confirmationContext),
    ...makeProjectOperations(context),
    ...makeProjectContextOperations(context),
    ...makeWorkspaceReadOperations(request),
    ...makeWorkspaceMutationOperations(context),
  };
};

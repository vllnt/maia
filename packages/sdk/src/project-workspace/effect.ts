import {
  projectArchiveConfirmResultSchema,
  projectArchivePreviewResultSchema,
  projectContextListResultSchema,
  type ProjectContextRecordParameters,
  type ProjectContextRecordResult,
  projectContextRecordResultSchema,
  projectContextShowResultSchema,
  projectCreateConfirmResultSchema,
  projectCreatePreviewResultSchema,
  projectDiscoverResultSchema,
  projectInstructionsChangeConfirmResultSchema,
  projectInstructionsChangePreviewResultSchema,
  projectInstructionsShowResultSchema,
  projectListResultSchema,
  projectRegisterResultSchema,
  projectRenameConfirmResultSchema,
  projectRenamePreviewResultSchema,
  projectRestoreConfirmResultSchema,
  projectRestorePreviewResultSchema,
  projectShowResultSchema,
  type RuntimeParser,
  workspaceCodeHostAccessShowResultSchema,
  workspaceCodeHostIssuesListResultSchema,
  workspaceCodeHostPullRequestsListResultSchema,
  workspaceContextShowResultSchema,
  workspaceListResultSchema,
  type WorkspaceMembershipAttachParameters,
  type WorkspaceMembershipAttachResult,
  workspaceMembershipAttachResultSchema,
  workspaceRepositoryAttachResultSchema,
  type WorkspaceSelectParameters,
  type WorkspaceSelectResult,
  workspaceSelectResultSchema,
  workspaceShowResultSchema,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import {
  type EffectClient,
  failInvalidResponse,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import type {
  LocalNodeRequestOptions,
  MaiaClientError,
} from "../request/index.js";

import type {
  InvalidProjectWorkspaceResponse,
  ProjectWorkspaceClient,
} from "./project-workspace.js";

type ProjectWorkspaceRequestContext<TError> = {
  readonly invalidResponse: InvalidProjectWorkspaceResponse;
  readonly request: LocalNodeEffectRequester<TError>;
};

/** The result when its echo matches the request; the caller's rejection otherwise. */
const matchedResult = <TResult>(
  context: ProjectWorkspaceRequestContext<unknown>,
  result: TResult,
  matches: boolean,
): Effect.Effect<TResult, MaiaClientError> =>
  matches
    ? Effect.succeed(result)
    : failInvalidResponse(context.invalidResponse);

const requestWorkspaceMembershipAttach = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
  parameters: WorkspaceMembershipAttachParameters,
  options: LocalNodeRequestOptions,
): Effect.Effect<WorkspaceMembershipAttachResult, MaiaClientError | TError> =>
  context
    .request(
      { method: "workspace.membership.attach", parameters },
      workspaceMembershipAttachResultSchema,
      options,
    )
    .pipe(
      Effect.flatMap((result) =>
        matchedResult(
          context,
          result,
          result.receipt.commandId === parameters.commandId &&
            result.workspace.id === parameters.workspaceId &&
            result.membership.workspaceId === parameters.workspaceId &&
            result.membership.projectId === parameters.projectId &&
            result.membership.repositoryId === parameters.repositoryId,
        ),
      ),
    );

const requestWorkspaceSelect = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
  parameters: WorkspaceSelectParameters,
  options: LocalNodeRequestOptions,
): Effect.Effect<WorkspaceSelectResult, MaiaClientError | TError> =>
  context
    .request(
      { method: "workspace.select", parameters },
      workspaceSelectResultSchema,
      options,
    )
    .pipe(
      Effect.flatMap((result) =>
        matchedResult(
          context,
          result,
          result.receipt.commandId === parameters.commandId &&
            result.workspace.id === parameters.workspaceId &&
            result.context.systemPromptInput.focus.projectId ===
              parameters.projectId &&
            result.context.systemPromptInput.focus.repositoryId ===
              parameters.repositoryId,
        ),
      ),
    );

const requestProjectContextRecord = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
  parameters: ProjectContextRecordParameters,
  options: LocalNodeRequestOptions,
): Effect.Effect<ProjectContextRecordResult, MaiaClientError | TError> =>
  context
    .request(
      { method: "project.context.record", parameters },
      projectContextRecordResultSchema,
      options,
    )
    .pipe(
      Effect.flatMap((result) =>
        matchedResult(
          context,
          result,
          result.receipt.commandId === parameters.commandId &&
            result.note.body === parameters.body &&
            result.note.projectId === parameters.projectId &&
            result.note.attribution === parameters.attribution,
        ),
      ),
    );

const makeProjectOperations = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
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
const makeProjectContextOperations = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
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

const makeWorkspaceReadOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, TError>,
  "listWorkspaces" | "showWorkspace" | "showWorkspaceContext"
> => ({
  listWorkspaces: (parameters, options) =>
    request(
      { method: "workspace.list", parameters },
      workspaceListResultSchema,
      options,
    ),
  showWorkspace: (parameters, options) =>
    request(
      { method: "workspace.show", parameters },
      workspaceShowResultSchema,
      options,
    ),
  showWorkspaceContext: (parameters, options) =>
    request(
      { method: "workspace.context.show", parameters },
      workspaceContextShowResultSchema,
      options,
    ),
});

/** The Git repositories on the Node's machine that are no Project yet. */
const makeProjectDiscovery = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<EffectClient<ProjectWorkspaceClient, TError>, "discoverProjects"> => ({
  discoverProjects: (parameters, options) =>
    request(
      { method: "project.discover", parameters },
      projectDiscoverResultSchema,
      options,
    ),
});

/** Whether Maia may read a Workspace's repository at its code host, and its pull requests and issues. */
const makeCodeHostReads = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, TError>,
  | "listWorkspaceCodeHostIssues"
  | "listWorkspaceCodeHostPullRequests"
  | "showWorkspaceCodeHostAccess"
> => ({
  listWorkspaceCodeHostIssues: (parameters, options) =>
    request(
      { method: "workspace.code-host.issues.list", parameters },
      workspaceCodeHostIssuesListResultSchema,
      options,
    ),
  listWorkspaceCodeHostPullRequests: (parameters, options) =>
    request(
      { method: "workspace.code-host.pull-requests.list", parameters },
      workspaceCodeHostPullRequestsListResultSchema,
      options,
    ),
  showWorkspaceCodeHostAccess: (parameters, options) =>
    request(
      { method: "workspace.code-host.access.show", parameters },
      workspaceCodeHostAccessShowResultSchema,
      options,
    ),
});

const makeWorkspaceMutationOperations = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
  "attachWorkspaceMembership" | "attachWorkspaceRepository" | "selectWorkspace"
> => ({
  attachWorkspaceMembership: (parameters, options) =>
    requestWorkspaceMembershipAttach(context, parameters, options),
  attachWorkspaceRepository: (parameters, options) =>
    context.request(
      { method: "workspace.repository.attach", parameters },
      workspaceRepositoryAttachResultSchema,
      options,
    ),
  selectWorkspace: (parameters, options) =>
    requestWorkspaceSelect(context, parameters, options),
});

const makeProjectCreatePreview = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
  "previewProjectCreate"
> => ({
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
const makeProjectRenamePreview = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
  "previewProjectRename"
> => ({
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
const makeProjectCreateConfirmation = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
  "confirmProjectCreate"
> => ({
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
const makeProjectRenameConfirmation = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
  "confirmProjectRename"
> => ({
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

const makeProjectInstructionsPreview = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
  "previewProjectInstructionsChange"
> => ({
  previewProjectInstructionsChange: (parameters, options) =>
    context
      .request(
        { method: "project.instructions.change.preview", parameters },
        projectInstructionsChangePreviewResultSchema,
        options,
      )
      .pipe(
        Effect.flatMap((result) =>
          matchedResult(
            context,
            result,
            result.commandId === parameters.commandId &&
              result.projectId === parameters.projectId &&
              result.expectedRevision === parameters.expectedRevision &&
              result.text === parameters.text,
          ),
        ),
      ),
});
const makeProjectInstructionsShow = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
  "showProjectInstructions"
> => ({
  showProjectInstructions: (parameters, options) =>
    context
      .request(
        { method: "project.instructions.show", parameters },
        projectInstructionsShowResultSchema,
        options,
      )
      .pipe(
        Effect.flatMap((result) =>
          matchedResult(
            context,
            result,
            result.projectId === parameters.projectId &&
              (result.instructions === null ||
                result.instructions.projectId === parameters.projectId),
          ),
        ),
      ),
});
const makeProjectInstructionsConfirmation = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
  "confirmProjectInstructionsChange"
> => ({
  confirmProjectInstructionsChange: (parameters, options) =>
    context.request(
      { method: "project.instructions.change.confirm", parameters },
      {
        parse: (value) => {
          const result =
            projectInstructionsChangeConfirmResultSchema.parse(value);
          return result.commandId === parameters.commandId &&
            result.projectId === parameters.projectId &&
            result.expectedRevision === parameters.expectedRevision &&
            result.inputDigest === parameters.inputDigest
            ? result
            : context.invalidResponse();
        },
      },
      options,
    ),
});

type LifecycleTarget = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly projectId: string;
};
type LifecycleConfirmTarget = LifecycleTarget & {
  readonly inputDigest: string;
};
/** An archive or restore preview echoes the Project and the revision the person saw. */
const lifecyclePreviewParser = <TResult extends LifecycleTarget>(
  invalidResponse: InvalidProjectWorkspaceResponse,
  schema: RuntimeParser<TResult>,
  parameters: LifecycleTarget,
): RuntimeParser<TResult> => ({
  parse: (value) => {
    const result = schema.parse(value);
    return result.commandId === parameters.commandId &&
      result.projectId === parameters.projectId &&
      result.expectedRevision === parameters.expectedRevision
      ? result
      : invalidResponse();
  },
});

/** A confirmation also echoes the digest its preview gave. */
const lifecycleConfirmParser = <
  TResult extends Omit<LifecycleConfirmTarget, "projectId"> & {
    readonly project: { readonly id: string };
  },
>(
  invalidResponse: InvalidProjectWorkspaceResponse,
  schema: RuntimeParser<TResult>,
  parameters: LifecycleConfirmTarget,
): RuntimeParser<TResult> => ({
  parse: (value) => {
    const result = schema.parse(value);
    return result.commandId === parameters.commandId &&
      result.project.id === parameters.projectId &&
      result.expectedRevision === parameters.expectedRevision &&
      result.inputDigest === parameters.inputDigest
      ? result
      : invalidResponse();
  },
});

const makeProjectLifecyclePreviews = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
  "previewProjectArchive" | "previewProjectRestore"
> => ({
  previewProjectArchive: (parameters, options) =>
    context.request(
      { method: "project.archive.preview", parameters },
      lifecyclePreviewParser(
        context.invalidResponse,
        projectArchivePreviewResultSchema,
        parameters,
      ),
      options,
    ),
  previewProjectRestore: (parameters, options) =>
    context.request(
      { method: "project.restore.preview", parameters },
      lifecyclePreviewParser(
        context.invalidResponse,
        projectRestorePreviewResultSchema,
        parameters,
      ),
      options,
    ),
});

const makeProjectLifecycleConfirmations = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): Pick<
  EffectClient<ProjectWorkspaceClient, MaiaClientError | TError>,
  "confirmProjectArchive" | "confirmProjectRestore"
> => ({
  confirmProjectArchive: (parameters, options) =>
    context.request(
      { method: "project.archive.confirm", parameters },
      lifecycleConfirmParser(
        context.invalidResponse,
        projectArchiveConfirmResultSchema,
        parameters,
      ),
      options,
    ),
  confirmProjectRestore: (parameters, options) =>
    context.request(
      { method: "project.restore.confirm", parameters },
      lifecycleConfirmParser(
        context.invalidResponse,
        projectRestoreConfirmResultSchema,
        parameters,
      ),
      options,
    ),
});

/** Confirmations whose rejected acknowledgement reports an unknown outcome. */
const confirmationContextOf = <TError>(
  context: ProjectWorkspaceRequestContext<TError>,
): ProjectWorkspaceRequestContext<MaiaClientError | TError> => ({
  invalidResponse: context.invalidResponse,
  request: (payload, output, options) =>
    verifiedMutation(context.request(payload, output, options), options),
});

export const makeProjectWorkspaceOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
  invalidResponse: InvalidProjectWorkspaceResponse,
): EffectClient<ProjectWorkspaceClient, MaiaClientError | TError> => {
  const context = { invalidResponse, request };
  const confirmationContext = confirmationContextOf(context);
  return {
    ...makeProjectCreatePreview(context),
    ...makeProjectRenamePreview(context),
    ...makeProjectCreateConfirmation(confirmationContext),
    ...makeProjectRenameConfirmation(confirmationContext),
    ...makeProjectLifecyclePreviews(context),
    ...makeProjectLifecycleConfirmations(confirmationContext),
    ...makeProjectInstructionsPreview(context),
    ...makeProjectInstructionsShow(context),
    ...makeProjectInstructionsConfirmation(confirmationContext),
    ...makeProjectOperations(context),
    ...makeProjectContextOperations(context),
    ...makeWorkspaceReadOperations(request),
    ...makeProjectDiscovery(request),
    ...makeCodeHostReads(request),
    ...makeWorkspaceMutationOperations(context),
  };
};

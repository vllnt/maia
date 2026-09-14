import { basename, resolve } from "node:path";

import type {
  ExecutionCatalogGetResult,
  ExecutionCommandRunParameters,
  ExecutionCommandRunResult,
  ExecutionFileReadParameters,
  ExecutionFileReadResult,
  ExecutionPlacementCreateParameters,
  ExecutionPlacementCreateResult,
  ExecutionPlacementShowParameters,
  ExecutionPlacementShowResult,
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCheckpointCreateResult,
  ExecutionWorktreeCheckpointShowResult,
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeCreateResult,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeImportResult,
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeReconcileResult,
  ExecutionWorktreeRemoveApplyParameters,
  ExecutionWorktreeRemoveApplyResult,
  ExecutionWorktreeRemovePlanResult,
  ExecutionWorktreeStatusResult,
  ProjectContextListResult,
  ProjectContextRecordResult,
  ProjectContextShowResult,
  ProjectListResult,
  ProjectRegisterResult,
  ProjectShowResult,
  ReceiptGetResult,
  ReceiptListParameters,
  ReceiptListResult,
  WorkspaceContextShowResult,
  WorkspaceExecutionConfigureParameters,
  WorkspaceExecutionConfigureResult,
  WorkspaceExecutionShowResult,
  WorkspaceListResult,
  WorkspaceMembershipAttachParameters,
  WorkspaceMembershipAttachResult,
  WorkspaceRepositoryAttachResult,
  WorkspaceSelectParameters,
  WorkspaceSelectResult,
  WorkspaceShowResult,
} from "@maiaos/sdk";
import {
  executionCommandRunParametersSchema,
  executionFileReadParametersSchema,
  executionPlacementCreateParametersSchema,
  executionPlacementShowParametersSchema,
  executionWorktreeCheckpointCreateParametersSchema,
  executionWorktreeCheckpointShowParametersSchema,
  executionWorktreeCreateParametersSchema,
  executionWorktreeImportParametersSchema,
  executionWorktreeReconcileParametersSchema,
  executionWorktreeRemoveApplyParametersSchema,
  executionWorktreeRemovePlanParametersSchema,
  executionWorktreeStatusParametersSchema,
  projectContextListParametersSchema,
  projectContextRecordParametersSchema,
  projectContextShowParametersSchema,
  projectListParametersSchema,
  projectRegisterParametersSchema,
  projectShowParametersSchema,
  receiptGetParametersSchema,
  receiptListParametersSchema,
  workspaceContextShowParametersSchema,
  workspaceExecutionConfigureParametersSchema,
  workspaceExecutionShowParametersSchema,
  workspaceListParametersSchema,
  workspaceMembershipAttachParametersSchema,
  workspaceRepositoryAttachParametersSchema,
  workspaceSelectParametersSchema,
  workspaceShowParametersSchema,
} from "@maiaos/sdk";

import {
  type CliNodeOperations,
  type CliNodeResult,
  makeCliNodeOperations,
  newCliIdentifier,
  outcomeCanBeAmbiguous,
} from "../local-node/client.js";

export type {
  CliMutationRecovery,
  CliNodeResult,
} from "../local-node/client.js";

type OptionalCommand<TValue> = TValue extends unknown
  ? Omit<TValue, "commandId"> & { readonly commandId?: string }
  : never;
export type CreateExecutionPlacementInput =
  OptionalCommand<ExecutionPlacementCreateParameters>;
export type CreateExecutionCheckpointInput =
  OptionalCommand<ExecutionWorktreeCheckpointCreateParameters>;
export type CreateExecutionWorktreeInput =
  OptionalCommand<ExecutionWorktreeCreateParameters>;
export type ImportExecutionWorktreeInput =
  OptionalCommand<ExecutionWorktreeImportParameters>;
export type ReconcileExecutionWorktreeInput =
  OptionalCommand<ExecutionWorktreeReconcileParameters>;
export type AttachWorkspaceMembershipInput =
  OptionalCommand<WorkspaceMembershipAttachParameters>;
export type SelectWorkspaceInput = OptionalCommand<WorkspaceSelectParameters>;
export type RemoveExecutionWorktreeInput =
  OptionalCommand<ExecutionWorktreeRemoveApplyParameters>;

export type RegisterProjectInput = {
  readonly commandId?: string;
  readonly name?: string;
  readonly path: string;
};

export type RecordProjectContextInput = {
  readonly body: string;
  readonly commandId?: string;
  readonly projectId: string;
};

export type AttachRepositoryInput = RegisterProjectInput & {
  readonly expectedRevision: string;
  readonly workspaceId: string;
};

export type RunExecutionCommandInput = Omit<
  ExecutionCommandRunParameters,
  "commandId"
> & { readonly commandId?: string };

export type ReadExecutionFileInput = Omit<
  ExecutionFileReadParameters,
  "commandId"
> & { readonly commandId?: string };

export type ConfigureWorkspaceExecutionInput =
  | (Omit<
      Extract<WorkspaceExecutionConfigureParameters, { operation: "clear" }>,
      "commandId"
    > & { readonly commandId?: string })
  | (Omit<
      Extract<WorkspaceExecutionConfigureParameters, { operation: "set" }>,
      "commandId"
    > & { readonly commandId?: string });

export const projectWorkspaceClientInternals = {
  outcomeCanBeAmbiguous,
} as const;

// eslint-disable-next-line max-lines-per-function -- Mechanical binding keeps every Node operation on one explicit invocation connector.
export const makeProjectWorkspaceClient = (node: CliNodeOperations) => {
  const registerProject = (
    input: RegisterProjectInput,
  ): Promise<CliNodeResult<ProjectRegisterResult>> => {
    const rootPath = resolve(input.path);
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      {
        commandId,
        expectedRevision: "0",
        name: input.name ?? basename(rootPath),
        rootPath,
      },
      projectRegisterParametersSchema,
      (client, parameters, options) =>
        client.registerProject(parameters, options),
      { commandId },
    );
  };

  const listProjectContext = (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly projectId: string;
  }): Promise<CliNodeResult<ProjectContextListResult>> => {
    return node.runValidatedNodeOperation(
      input,
      projectContextListParametersSchema,
      (client, parameters, options) =>
        client.listProjectContext(parameters, options),
    );
  };

  const listProjects = (input: {
    readonly afterCursor: string;
    readonly limit: number;
  }): Promise<CliNodeResult<ProjectListResult>> => {
    return node.runValidatedNodeOperation(
      input,
      projectListParametersSchema,
      (client, parameters, options) => client.listProjects(parameters, options),
    );
  };

  const recordProjectContext = (
    input: RecordProjectContextInput,
  ): Promise<CliNodeResult<ProjectContextRecordResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      {
        attribution: "user",
        body: input.body,
        commandId,
        projectId: input.projectId,
      },
      projectContextRecordParametersSchema,
      (client, parameters, options) =>
        client.recordProjectContext(parameters, options),
      { commandId },
    );
  };

  const showProject = (
    projectId: string,
  ): Promise<CliNodeResult<ProjectShowResult>> => {
    return node.runValidatedNodeOperation(
      { projectId },
      projectShowParametersSchema,
      (client, parameters, options) => client.showProject(parameters, options),
    );
  };

  const showProjectContext = (
    noteId: string,
  ): Promise<CliNodeResult<ProjectContextShowResult>> => {
    return node.runValidatedNodeOperation(
      { noteId },
      projectContextShowParametersSchema,
      (client, parameters, options) =>
        client.showProjectContext(parameters, options),
    );
  };

  const listWorkspaces = (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly projectId: string;
  }): Promise<CliNodeResult<WorkspaceListResult>> => {
    return node.runValidatedNodeOperation(
      input,
      workspaceListParametersSchema,
      (client, parameters, options) =>
        client.listWorkspaces(parameters, options),
    );
  };

  const attachWorkspaceMembership = (
    input: AttachWorkspaceMembershipInput,
  ): Promise<CliNodeResult<WorkspaceMembershipAttachResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      workspaceMembershipAttachParametersSchema,
      (client, parameters, options) =>
        client.attachWorkspaceMembership(parameters, options),
      { commandId },
    );
  };

  const selectWorkspace = (
    input: SelectWorkspaceInput,
  ): Promise<CliNodeResult<WorkspaceSelectResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      workspaceSelectParametersSchema,
      (client, parameters, options) =>
        client.selectWorkspace(parameters, options),
      { commandId },
    );
  };

  const showWorkspaceContext = (): Promise<
    CliNodeResult<WorkspaceContextShowResult>
  > =>
    node.runValidatedNodeOperation(
      {},
      workspaceContextShowParametersSchema,
      (client, parameters, options) =>
        client.showWorkspaceContext(parameters, options),
    );

  const showWorkspace = (
    workspaceId: string,
  ): Promise<CliNodeResult<WorkspaceShowResult>> => {
    return node.runValidatedNodeOperation(
      { workspaceId },
      workspaceShowParametersSchema,
      (client, parameters, options) =>
        client.showWorkspace(parameters, options),
    );
  };

  const createExecutionPlacement = (
    input: CreateExecutionPlacementInput,
  ): Promise<CliNodeResult<ExecutionPlacementCreateResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      executionPlacementCreateParametersSchema,
      (client, parameters, options) =>
        client.createExecutionPlacement(parameters, options),
      { commandId },
    );
  };

  const showExecutionPlacement = (
    input: ExecutionPlacementShowParameters,
  ): Promise<CliNodeResult<ExecutionPlacementShowResult>> =>
    node.runValidatedNodeOperation(
      input,
      executionPlacementShowParametersSchema,
      (client, parameters, options) =>
        client.showExecutionPlacement(parameters, options),
    );

  const createExecutionWorktree = (
    input: CreateExecutionWorktreeInput,
  ): Promise<CliNodeResult<ExecutionWorktreeCreateResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      executionWorktreeCreateParametersSchema,
      (client, parameters, options) =>
        client.createExecutionWorktree(parameters, options),
      { commandId },
    );
  };

  const importExecutionWorktree = (
    input: ImportExecutionWorktreeInput,
  ): Promise<CliNodeResult<ExecutionWorktreeImportResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId, rootPath: resolve(input.rootPath) },
      executionWorktreeImportParametersSchema,
      (client, parameters, options) =>
        client.importExecutionWorktree(parameters, options),
      { commandId },
    );
  };

  const showExecutionWorktreeStatus = (
    workspaceId: string,
  ): Promise<CliNodeResult<ExecutionWorktreeStatusResult>> =>
    node.runValidatedNodeOperation(
      { workspaceId },
      executionWorktreeStatusParametersSchema,
      (client, parameters, options) =>
        client.showExecutionWorktreeStatus(parameters, options),
    );

  const reconcileExecutionWorktree = (
    input: ReconcileExecutionWorktreeInput,
  ): Promise<CliNodeResult<ExecutionWorktreeReconcileResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      executionWorktreeReconcileParametersSchema,
      (client, parameters, options) =>
        client.reconcileExecutionWorktree(parameters, options),
      { commandId },
    );
  };

  const planExecutionWorktreeRemove = (
    workspaceId: string,
  ): Promise<CliNodeResult<ExecutionWorktreeRemovePlanResult>> =>
    node.runValidatedNodeOperation(
      { workspaceId },
      executionWorktreeRemovePlanParametersSchema,
      (client, parameters, options) =>
        client.planExecutionWorktreeRemove(parameters, options),
    );

  const removeExecutionWorktree = (
    input: RemoveExecutionWorktreeInput,
  ): Promise<CliNodeResult<ExecutionWorktreeRemoveApplyResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      executionWorktreeRemoveApplyParametersSchema,
      (client, parameters, options) =>
        client.removeExecutionWorktree(parameters, options),
      { commandId },
    );
  };

  const createExecutionCheckpoint = (
    input: CreateExecutionCheckpointInput,
  ): Promise<CliNodeResult<ExecutionWorktreeCheckpointCreateResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      executionWorktreeCheckpointCreateParametersSchema,
      (client, parameters, options) =>
        client.createExecutionCheckpoint(parameters, options),
      { commandId },
    );
  };

  const showExecutionCheckpoint = (
    checkpointId: string,
  ): Promise<CliNodeResult<ExecutionWorktreeCheckpointShowResult>> =>
    node.runValidatedNodeOperation(
      { checkpointId },
      executionWorktreeCheckpointShowParametersSchema,
      (client, parameters, options) =>
        client.showExecutionCheckpoint(parameters, options),
    );

  const readExecutionCatalog = (): Promise<
    CliNodeResult<ExecutionCatalogGetResult>
  > =>
    node.runNodeClientOperation((client, options) =>
      client.readExecutionCatalog({}, options),
    );

  const readExecutionFile = (
    input: ReadExecutionFileInput,
  ): Promise<CliNodeResult<ExecutionFileReadResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      executionFileReadParametersSchema,
      (client, parameters, options) =>
        client.readExecutionFile(parameters, options),
      { commandId },
    );
  };

  const runExecutionCommand = (
    input: RunExecutionCommandInput,
  ): Promise<CliNodeResult<ExecutionCommandRunResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      executionCommandRunParametersSchema,
      (client, parameters, options) =>
        client.runExecutionCommand(parameters, options),
      { commandId },
    );
  };

  const showWorkspaceExecution = (
    workspaceId: string,
  ): Promise<CliNodeResult<WorkspaceExecutionShowResult>> => {
    return node.runValidatedNodeOperation(
      { workspaceId },
      workspaceExecutionShowParametersSchema,
      (client, parameters, options) =>
        client.showWorkspaceExecution(parameters, options),
    );
  };

  const configureWorkspaceExecution = (
    input: ConfigureWorkspaceExecutionInput,
  ): Promise<CliNodeResult<WorkspaceExecutionConfigureResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      workspaceExecutionConfigureParametersSchema,
      (client, parameters, options) =>
        client.configureWorkspaceExecution(parameters, options),
      { commandId },
    );
  };

  const attachWorkspaceRepository = (
    input: AttachRepositoryInput,
  ): Promise<CliNodeResult<WorkspaceRepositoryAttachResult>> => {
    const rootPath = resolve(input.path);
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      {
        commandId,
        expectedRevision: input.expectedRevision,
        name: input.name ?? basename(rootPath),
        rootPath,
        workspaceId: input.workspaceId,
      },
      workspaceRepositoryAttachParametersSchema,
      (client, parameters, options) =>
        client.attachWorkspaceRepository(parameters, options),
      { commandId },
    );
  };

  const getReceipt = (
    commandId: string,
  ): Promise<CliNodeResult<ReceiptGetResult>> => {
    return node.runValidatedNodeOperation(
      { commandId },
      receiptGetParametersSchema,
      (client, parameters, options) => client.getReceipt(parameters, options),
    );
  };

  const listReceipts = (
    input: ReceiptListParameters,
  ): Promise<CliNodeResult<ReceiptListResult>> => {
    return node.runValidatedNodeOperation(
      input,
      receiptListParametersSchema,
      (client, parameters, options) => client.listReceipts(parameters, options),
    );
  };

  return {
    attachWorkspaceMembership,
    attachWorkspaceRepository,
    configureWorkspaceExecution,
    createExecutionCheckpoint,
    createExecutionPlacement,
    createExecutionWorktree,
    getReceipt,
    importExecutionWorktree,
    listProjectContext,
    listProjects,
    listReceipts,
    listWorkspaces,
    planExecutionWorktreeRemove,
    readExecutionCatalog,
    readExecutionFile,
    reconcileExecutionWorktree,
    recordProjectContext,
    registerProject,
    removeExecutionWorktree,
    runExecutionCommand,
    selectWorkspace,
    showExecutionCheckpoint,
    showExecutionPlacement,
    showExecutionWorktreeStatus,
    showProject,
    showProjectContext,
    showWorkspace,
    showWorkspaceContext,
    showWorkspaceExecution,
  };
};

export const {
  attachWorkspaceMembership,
  attachWorkspaceRepository,
  configureWorkspaceExecution,
  createExecutionCheckpoint,
  createExecutionPlacement,
  createExecutionWorktree,
  getReceipt,
  importExecutionWorktree,
  listProjectContext,
  listProjects,
  listReceipts,
  listWorkspaces,
  planExecutionWorktreeRemove,
  readExecutionCatalog,
  readExecutionFile,
  reconcileExecutionWorktree,
  recordProjectContext,
  registerProject,
  removeExecutionWorktree,
  runExecutionCommand,
  selectWorkspace,
  showExecutionCheckpoint,
  showExecutionPlacement,
  showExecutionWorktreeStatus,
  showProject,
  showProjectContext,
  showWorkspace,
  showWorkspaceContext,
  showWorkspaceExecution,
} = makeProjectWorkspaceClient(makeCliNodeOperations());

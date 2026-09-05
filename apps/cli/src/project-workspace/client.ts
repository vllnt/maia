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
  type CliNodeResult,
  newCliIdentifier,
  outcomeCanBeAmbiguous,
  runNodeClientOperation,
  runValidatedNodeOperation,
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

export const registerProject = (
  input: RegisterProjectInput,
): Promise<CliNodeResult<ProjectRegisterResult>> => {
  const rootPath = resolve(input.path);
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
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

export const projectWorkspaceClientInternals = {
  outcomeCanBeAmbiguous,
} as const;

export const listProjects = (input: {
  readonly afterCursor: string;
  readonly limit: number;
}): Promise<CliNodeResult<ProjectListResult>> => {
  return runValidatedNodeOperation(
    input,
    projectListParametersSchema,
    (client, parameters, options) => client.listProjects(parameters, options),
  );
};

export const showProject = (
  projectId: string,
): Promise<CliNodeResult<ProjectShowResult>> => {
  return runValidatedNodeOperation(
    { projectId },
    projectShowParametersSchema,
    (client, parameters, options) => client.showProject(parameters, options),
  );
};

export const listWorkspaces = (input: {
  readonly afterCursor: string;
  readonly limit: number;
  readonly projectId: string;
}): Promise<CliNodeResult<WorkspaceListResult>> => {
  return runValidatedNodeOperation(
    input,
    workspaceListParametersSchema,
    (client, parameters, options) => client.listWorkspaces(parameters, options),
  );
};

export const attachWorkspaceMembership = (
  input: AttachWorkspaceMembershipInput,
): Promise<CliNodeResult<WorkspaceMembershipAttachResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    workspaceMembershipAttachParametersSchema,
    (client, parameters, options) =>
      client.attachWorkspaceMembership(parameters, options),
    { commandId },
  );
};

export const selectWorkspace = (
  input: SelectWorkspaceInput,
): Promise<CliNodeResult<WorkspaceSelectResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    workspaceSelectParametersSchema,
    (client, parameters, options) =>
      client.selectWorkspace(parameters, options),
    { commandId },
  );
};

export const showWorkspaceContext = (): Promise<
  CliNodeResult<WorkspaceContextShowResult>
> =>
  runValidatedNodeOperation(
    {},
    workspaceContextShowParametersSchema,
    (client, parameters, options) =>
      client.showWorkspaceContext(parameters, options),
  );

export const showWorkspace = (
  workspaceId: string,
): Promise<CliNodeResult<WorkspaceShowResult>> => {
  return runValidatedNodeOperation(
    { workspaceId },
    workspaceShowParametersSchema,
    (client, parameters, options) => client.showWorkspace(parameters, options),
  );
};

export const createExecutionPlacement = (
  input: CreateExecutionPlacementInput,
): Promise<CliNodeResult<ExecutionPlacementCreateResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    executionPlacementCreateParametersSchema,
    (client, parameters, options) =>
      client.createExecutionPlacement(parameters, options),
    { commandId },
  );
};

export const showExecutionPlacement = (
  input: ExecutionPlacementShowParameters,
): Promise<CliNodeResult<ExecutionPlacementShowResult>> =>
  runValidatedNodeOperation(
    input,
    executionPlacementShowParametersSchema,
    (client, parameters, options) =>
      client.showExecutionPlacement(parameters, options),
  );

export const createExecutionWorktree = (
  input: CreateExecutionWorktreeInput,
): Promise<CliNodeResult<ExecutionWorktreeCreateResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    executionWorktreeCreateParametersSchema,
    (client, parameters, options) =>
      client.createExecutionWorktree(parameters, options),
    { commandId },
  );
};

export const importExecutionWorktree = (
  input: ImportExecutionWorktreeInput,
): Promise<CliNodeResult<ExecutionWorktreeImportResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId, rootPath: resolve(input.rootPath) },
    executionWorktreeImportParametersSchema,
    (client, parameters, options) =>
      client.importExecutionWorktree(parameters, options),
    { commandId },
  );
};

export const showExecutionWorktreeStatus = (
  workspaceId: string,
): Promise<CliNodeResult<ExecutionWorktreeStatusResult>> =>
  runValidatedNodeOperation(
    { workspaceId },
    executionWorktreeStatusParametersSchema,
    (client, parameters, options) =>
      client.showExecutionWorktreeStatus(parameters, options),
  );

export const reconcileExecutionWorktree = (
  input: ReconcileExecutionWorktreeInput,
): Promise<CliNodeResult<ExecutionWorktreeReconcileResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    executionWorktreeReconcileParametersSchema,
    (client, parameters, options) =>
      client.reconcileExecutionWorktree(parameters, options),
    { commandId },
  );
};

export const planExecutionWorktreeRemove = (
  workspaceId: string,
): Promise<CliNodeResult<ExecutionWorktreeRemovePlanResult>> =>
  runValidatedNodeOperation(
    { workspaceId },
    executionWorktreeRemovePlanParametersSchema,
    (client, parameters, options) =>
      client.planExecutionWorktreeRemove(parameters, options),
  );

export const removeExecutionWorktree = (
  input: RemoveExecutionWorktreeInput,
): Promise<CliNodeResult<ExecutionWorktreeRemoveApplyResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    executionWorktreeRemoveApplyParametersSchema,
    (client, parameters, options) =>
      client.removeExecutionWorktree(parameters, options),
    { commandId },
  );
};

export const createExecutionCheckpoint = (
  input: CreateExecutionCheckpointInput,
): Promise<CliNodeResult<ExecutionWorktreeCheckpointCreateResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    executionWorktreeCheckpointCreateParametersSchema,
    (client, parameters, options) =>
      client.createExecutionCheckpoint(parameters, options),
    { commandId },
  );
};

export const showExecutionCheckpoint = (
  checkpointId: string,
): Promise<CliNodeResult<ExecutionWorktreeCheckpointShowResult>> =>
  runValidatedNodeOperation(
    { checkpointId },
    executionWorktreeCheckpointShowParametersSchema,
    (client, parameters, options) =>
      client.showExecutionCheckpoint(parameters, options),
  );

export const readExecutionCatalog = (): Promise<
  CliNodeResult<ExecutionCatalogGetResult>
> =>
  runNodeClientOperation((client, options) =>
    client.readExecutionCatalog({}, options),
  );

export const readExecutionFile = (
  input: ReadExecutionFileInput,
): Promise<CliNodeResult<ExecutionFileReadResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    executionFileReadParametersSchema,
    (client, parameters, options) =>
      client.readExecutionFile(parameters, options),
    { commandId },
  );
};

export const runExecutionCommand = (
  input: RunExecutionCommandInput,
): Promise<CliNodeResult<ExecutionCommandRunResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    executionCommandRunParametersSchema,
    (client, parameters, options) =>
      client.runExecutionCommand(parameters, options),
    { commandId },
  );
};

export const showWorkspaceExecution = (
  workspaceId: string,
): Promise<CliNodeResult<WorkspaceExecutionShowResult>> => {
  return runValidatedNodeOperation(
    { workspaceId },
    workspaceExecutionShowParametersSchema,
    (client, parameters, options) =>
      client.showWorkspaceExecution(parameters, options),
  );
};

export const configureWorkspaceExecution = (
  input: ConfigureWorkspaceExecutionInput,
): Promise<CliNodeResult<WorkspaceExecutionConfigureResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    workspaceExecutionConfigureParametersSchema,
    (client, parameters, options) =>
      client.configureWorkspaceExecution(parameters, options),
    { commandId },
  );
};

export const attachWorkspaceRepository = (
  input: AttachRepositoryInput,
): Promise<CliNodeResult<WorkspaceRepositoryAttachResult>> => {
  const rootPath = resolve(input.path);
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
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

export const getReceipt = (
  commandId: string,
): Promise<CliNodeResult<ReceiptGetResult>> => {
  return runValidatedNodeOperation(
    { commandId },
    receiptGetParametersSchema,
    (client, parameters, options) => client.getReceipt(parameters, options),
  );
};

export const listReceipts = (
  input: ReceiptListParameters,
): Promise<CliNodeResult<ReceiptListResult>> => {
  return runValidatedNodeOperation(
    input,
    receiptListParametersSchema,
    (client, parameters, options) => client.listReceipts(parameters, options),
  );
};

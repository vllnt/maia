import type {
  ExecutionCatalogGetResult,
  ExecutionCommandRunResult,
  ExecutionFileReadResult,
  ExecutionPlacementCreateResult,
  ExecutionPlacementShowResult,
  ExecutionWorktreeCheckpointCreateResult,
  ExecutionWorktreeCheckpointShowResult,
  ExecutionWorktreeCreateResult,
  ExecutionWorktreeImportResult,
  ExecutionWorktreeReconcileResult,
  ExecutionWorktreeRemoveApplyResult,
  ExecutionWorktreeRemovePlanResult,
  ExecutionWorktreeStatusResult,
  ProjectContextListResult,
  ProjectContextRecordResult,
  ProjectContextShowResult,
  ProjectListResult,
  ProjectRegisterResult,
  ProjectShowResult,
  WorkspaceContextShowResult,
  WorkspaceExecutionConfigureResult,
  WorkspaceExecutionShowResult,
  WorkspaceListResult,
  WorkspaceMembershipAttachResult,
  WorkspaceRepositoryAttachResult,
  WorkspaceSelectResult,
  WorkspaceShowResult,
} from "@maiaos/sdk";

import { formatMerged } from "../../address-space/index.js";
import {
  cell,
  type CliIo,
  fields,
  formatRows,
  withNextPage,
  writeNodeResult,
} from "../../command-line/index.js";
import type { ListedNode } from "../../fleet/index.js";
import type { CliNodeResult } from "../../local-node/index.js";

/** The execution results the Project scope's leaves print. */
export type CliExecutionResult =
  | {
      readonly command: "execution.catalog";
      readonly result: ExecutionCatalogGetResult;
    }
  | {
      readonly command: "execution.checkpoint.create";
      readonly result: ExecutionWorktreeCheckpointCreateResult;
    }
  | {
      readonly command: "execution.checkpoint.show";
      readonly result: ExecutionWorktreeCheckpointShowResult;
    }
  | {
      readonly command: "execution.command.run";
      readonly result: ExecutionCommandRunResult;
    }
  | {
      readonly command: "execution.file.read";
      readonly result: ExecutionFileReadResult;
    }
  | {
      readonly command: "execution.placement.create";
      readonly result: ExecutionPlacementCreateResult;
    }
  | {
      readonly command: "execution.placement.show";
      readonly result: ExecutionPlacementShowResult;
    }
  | {
      readonly command: "execution.worktree.create";
      readonly result: ExecutionWorktreeCreateResult;
    }
  | {
      readonly command: "execution.worktree.import";
      readonly result: ExecutionWorktreeImportResult;
    }
  | {
      readonly command: "execution.worktree.reconcile";
      readonly result: ExecutionWorktreeReconcileResult;
    }
  | {
      readonly command: "execution.worktree.remove.apply";
      readonly result: ExecutionWorktreeRemoveApplyResult;
    }
  | {
      readonly command: "execution.worktree.remove.plan";
      readonly result: ExecutionWorktreeRemovePlanResult;
    }
  | {
      readonly command: "execution.worktree.status";
      readonly result: ExecutionWorktreeStatusResult;
    };

export type CliProjectResult =
  | {
      readonly command: "project.context.list";
      readonly result: ProjectContextListResult;
    }
  | {
      readonly command: "project.context.record";
      readonly result: {
        readonly delivery: ProjectContextRecordResult["delivery"];
        readonly noteId: string;
        readonly projectId: string;
        readonly receipt: ProjectContextRecordResult["receipt"];
        readonly sequence: string;
      };
    }
  | {
      readonly command: "project.context.show";
      readonly result: ProjectContextShowResult;
    }
  | { readonly command: "project.list"; readonly result: ProjectListResult }
  | {
      readonly command: "project.register";
      readonly result: {
        readonly checkoutId: string;
        readonly delivery: ProjectRegisterResult["delivery"];
        readonly projectId: string;
        readonly receipt: ProjectRegisterResult["receipt"];
        readonly repositoryId: string;
        readonly workspaceId: string;
      };
    }
  | { readonly command: "project.show"; readonly result: ProjectShowResult };

export type CliWorkspaceResult =
  | {
      readonly command: "workspace.context.show";
      readonly result: WorkspaceContextShowResult;
    }
  | {
      readonly command: "workspace.execution.configure";
      readonly result: {
        readonly binding?: WorkspaceExecutionConfigureResult["binding"];
        readonly delivery: WorkspaceExecutionConfigureResult["delivery"];
        readonly receipt: WorkspaceExecutionConfigureResult["receipt"];
        readonly resolution: WorkspaceExecutionConfigureResult["resolution"];
        readonly workspaceId: string;
        readonly workspaceRevision: string;
      };
    }
  | {
      readonly command: "workspace.execution.show";
      readonly result: WorkspaceExecutionShowResult;
    }
  | {
      readonly command: "workspace.list";
      readonly result: WorkspaceListResult;
    }
  | {
      readonly command: "workspace.membership.attach";
      readonly result: WorkspaceMembershipAttachResult;
    }
  | {
      readonly command: "workspace.repository.attach";
      readonly result: {
        readonly checkoutId: string;
        readonly delivery: WorkspaceRepositoryAttachResult["delivery"];
        readonly receipt: WorkspaceRepositoryAttachResult["receipt"];
        readonly repositoryId: string;
        readonly workspaceId: string;
        readonly workspaceRevision: string;
      };
    }
  | {
      readonly command: "workspace.select";
      readonly result: WorkspaceSelectResult;
    }
  | {
      readonly command: "workspace.show";
      readonly result: WorkspaceShowResult;
    };

type ListedProject = ProjectListResult["items"][number];

const projectRow = (project: ListedProject): string =>
  `${project.id}\t${cell(project.name)}\t${project.revision}`;

const PROJECT_TABLE = {
  empty: "No Projects. Register one with: maia project register <path>",
  headers: ["PROJECT", "NAME", "REVISION"],
};

const formatProjectList = (result: ProjectListResult): string =>
  withNextPage(
    formatRows(result.items, projectRow, PROJECT_TABLE),
    result.nextCursor,
  );

/** Every Node's Projects, each labeled with its Node, and each Node's next page or failure. */
export type CliProjectList = {
  readonly command: "project.list";
  readonly result: {
    readonly items: readonly (ListedProject & { readonly node: string })[];
    readonly method: "project.list";
    readonly nodes: readonly ListedNode[];
  };
};

/** A merged list leads with a NODE column and ends with each Node's next page or failure. */
export const formatProjectLists = ({ result }: CliProjectList): string =>
  formatMerged(result, projectRow, PROJECT_TABLE);

const formatProjectContextList = (result: ProjectContextListResult): string =>
  withNextPage(
    formatRows(
      result.items,
      (note: ProjectContextListResult["items"][number]) =>
        `${note.id}\t${note.sequence}\t${cell(note.body)}`,
      { empty: "No context notes.", headers: ["NOTE", "SEQUENCE", "BODY"] },
    ),
    result.nextCursor,
  );

const formatWorkspaceList = (result: WorkspaceListResult): string =>
  withNextPage(
    formatRows(
      result.items,
      (workspace: WorkspaceListResult["items"][number]) =>
        `${workspace.id}\t${cell(workspace.name)}\t${workspace.kind}\t${workspace.revision}`,
      {
        empty: "No Workspaces.",
        headers: ["WORKSPACE", "NAME", "KIND", "REVISION"],
      },
    ),
    result.nextCursor,
  );

/** Each Workspace result as a person reads it. */
export const formatWorkspaceResult = (result: CliWorkspaceResult): string => {
  switch (result.command) {
    case "workspace.context.show":
      return `${result.result.workspace.id}\t${result.result.workspace.revision}\t${result.result.context.contextRevision}\t${result.result.context.systemPromptInput.focus.projectId}\t${result.result.context.systemPromptInput.focus.repositoryId}\n`;
    case "workspace.execution.configure":
      return `${result.result.workspaceId}\t${result.result.workspaceRevision}\t${result.result.resolution.status}\t${result.result.resolution.reason}\n`;
    case "workspace.execution.show":
      return `${result.result.workspace.id}\t${result.result.workspace.revision}\t${result.result.resolution.status}\t${result.result.resolution.reason}\n`;
    case "workspace.list":
      return formatWorkspaceList(result.result);
    case "workspace.membership.attach":
      return `${result.result.membership.workspaceId}\t${result.result.workspace.revision}\t${result.result.context.contextRevision}\t${result.result.membership.projectId}\t${result.result.membership.repositoryId}\t${result.result.delivery}\t${result.result.receipt.receiptId}\n`;
    case "workspace.repository.attach":
      return `${result.result.repositoryId}\n`;
    case "workspace.select":
      return `${result.result.workspace.id}\t${result.result.workspace.revision}\t${result.result.context.contextRevision}\t${result.result.context.systemPromptInput.focus.projectId}\t${result.result.context.systemPromptInput.focus.repositoryId}\t${result.result.delivery}\t${result.result.receipt.receiptId}\n`;
    case "workspace.show":
      return `${result.result.workspace.id}\t${cell(result.result.workspace.name)}\t${result.result.workspace.revision}\n`;
  }
};

/** Each Project result as a person reads it. */
export const formatProjectResult = (result: CliProjectResult): string => {
  switch (result.command) {
    case "project.register":
      return `${fields([
        ["project", result.result.projectId],
        ["workspace", result.result.workspaceId],
        ["repository", result.result.repositoryId],
      ])}next: maia session create --project ${result.result.projectId} --base <branch> --harness codex-cli --text '<task>'\n`;
    case "project.list":
      return formatProjectList(result.result);
    case "project.show":
      return fields([
        ["project", result.result.project.id],
        ["name", result.result.project.name],
        ["revision", result.result.project.revision],
      ]);
    case "project.context.record":
      return `${result.result.noteId}\n`;
    case "project.context.list":
      return formatProjectContextList(result.result);
    case "project.context.show":
      return `${result.result.note.id}\t${result.result.note.sequence}\t${cell(result.result.note.body)}\n`;
  }
};

const formatExecutionPlacement = (
  result: Extract<
    CliExecutionResult,
    {
      readonly command:
        "execution.placement.create" | "execution.placement.show";
    }
  >,
): string => {
  const placement = result.result.placement;
  return `${placement.id}\t${placement.kind}\t${placement.instanceId}\t${placement.revision}\t${placement.fencingEpoch}\n`;
};

const formatExecutionWorktree = (
  result: Extract<
    CliExecutionResult,
    {
      readonly command:
        | "execution.checkpoint.create"
        | "execution.checkpoint.show"
        | `execution.worktree.${string}`;
    }
  >,
): string => {
  switch (result.command) {
    case "execution.worktree.create":
    case "execution.worktree.import":
      return `${result.result.workspace.id}\t${result.result.operation.id}\t${result.result.operation.state}\n`;
    case "execution.worktree.status":
      return `${result.result.workspace.id}\t${result.result.latestOperation.id}\t${result.result.latestOperation.state}\n`;
    case "execution.worktree.reconcile":
    case "execution.worktree.remove.apply":
      return `${result.result.operation.id}\t${result.result.operation.state}\t${result.result.operation.cleanup}\n`;
    case "execution.worktree.remove.plan":
      return `${result.result.plan.id}\t${String(result.result.plan.eligible)}\t${String(result.result.plan.blockers.length)}\n`;
    case "execution.checkpoint.create":
      return `${result.result.operation.id}\t${result.result.operation.state}${result.result.checkpoint === undefined ? "" : `\t${result.result.checkpoint.id}`}\n`;
    case "execution.checkpoint.show":
      return `${result.result.checkpoint.id}\t${result.result.checkpoint.sourceRevision}\n`;
  }
};

const formatExecutionCatalog = (
  result: Extract<
    CliExecutionResult,
    { readonly command: "execution.catalog" }
  >,
): string => {
  const [provider] = result.result.providers;
  return `${provider.id}\t${provider.kind}\t${provider.binding}\t${provider.reason}\n`;
};

/** Each execution result as a person reads it. */
export const formatExecutionResult = (result: CliExecutionResult): string => {
  if (result.command === "execution.catalog") {
    return formatExecutionCatalog(result);
  }
  if (result.command === "execution.command.run") {
    const operation = result.result.operation;
    return `${operation.id}\t${operation.state}\t${operation.cleanup}\n`;
  }
  if (result.command === "execution.file.read") {
    const operation = result.result.operation;
    return `${operation.id}\t${operation.state}\n`;
  }
  if (
    result.command === "execution.placement.create" ||
    result.command === "execution.placement.show"
  ) {
    return formatExecutionPlacement(result);
  }
  return formatExecutionWorktree(result);
};

type OutputContext = { readonly io: CliIo; readonly json: boolean };

/** Writes one Project leaf's result. */
export const writeProjectResult = <TValue>(
  result: CliNodeResult<TValue>,
  context: OutputContext,
  map: (value: TValue) => CliProjectResult,
): number =>
  writeNodeResult(result, context, {
    toResult: map,
    toText: formatProjectResult,
  });

/** Writes one Workspace leaf's result. */
export const writeWorkspaceResult = <TValue>(
  result: CliNodeResult<TValue>,
  context: OutputContext,
  map: (value: TValue) => CliWorkspaceResult,
): number =>
  writeNodeResult(result, context, {
    toResult: map,
    toText: formatWorkspaceResult,
  });

/** Writes one execution leaf's result. */
export const writeExecutionResult = <TValue>(
  result: CliNodeResult<TValue>,
  context: OutputContext,
  map: (value: TValue) => CliExecutionResult,
): number =>
  writeNodeResult(result, context, {
    toResult: map,
    toText: formatExecutionResult,
  });

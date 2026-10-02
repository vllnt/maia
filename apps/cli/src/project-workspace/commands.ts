import {
  MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES,
  type ProjectContextRecordResult,
  type ProjectRegisterResult,
  type WorkspaceExecutionConfigureResult,
  type WorkspaceExecutionSelection,
  type WorkspaceRepositoryAttachResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  type ParsedOptions,
  parseOptions,
  readCursor,
  readExpectedRevision,
  readPageSize,
  readRevisionOption,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";
import { runProjectGuardCommand } from "../project-guard/index.js";

import type {
  AttachRepositoryInput,
  AttachWorkspaceMembershipInput,
  ConfigureWorkspaceExecutionInput,
  RunExecutionCommandInput,
  SelectWorkspaceInput,
} from "./client.js";
import { runProjectMetadataCommand } from "./metadata-commands.js";

const WORKSPACE_REPOSITORY_ADD_USAGE =
  "maia [--json] workspace repo add <workspace-id> <repository> --expected-revision <revision> [--name <name>] [--command-id <id>]";

const summarizeProjectRegistration = (result: ProjectRegisterResult) => ({
  checkoutId: result.checkout.id,
  delivery: result.delivery,
  projectId: result.project.id,
  receipt: result.receipt,
  repositoryId: result.repository.id,
  workspaceId: result.workspace.id,
});

const summarizeRepositoryAttachment = (
  result: WorkspaceRepositoryAttachResult,
) => ({
  checkoutId: result.checkout.id,
  delivery: result.delivery,
  receipt: result.receipt,
  repositoryId: result.repository.id,
  workspaceId: result.workspace.id,
  workspaceRevision: result.workspace.revision,
});

const runProjectAdd = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--command-id", "--name"]));
    requirePositionals(parsed.positionals, 1, "maia project add <repository>");
    const path = parsed.positionals[0];
    if (path === undefined) {
      throw new CliArgumentError("The repository path is missing.");
    }
    const commandId = parsed.options.get("--command-id");
    const name = parsed.options.get("--name");
    const result = yield* context.dependencies.registerProject({
      path,
      ...(commandId === undefined ? {} : { commandId }),
      ...(name === undefined ? {} : { name }),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "project.add",
      result: summarizeProjectRegistration(value),
    }));
  });

const runProjectList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
    requirePositionals(parsed.positionals, 0, "maia project list");
    const result = yield* context.dependencies.listProjects({
      afterCursor: readCursor(parsed.options.get("--after")),
      limit: readPageSize(parsed.options.get("--limit")),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "project.list",
      result: value,
    }));
  });

const runProjectShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 1, "maia project show <project-id>");
    const projectId = parsed.positionals[0];
    if (projectId === undefined) {
      throw new CliArgumentError("The project identifier is missing.");
    }
    const result = yield* context.dependencies.showProject(projectId);
    return writeNodeResult(result, context, (value) => ({
      command: "project.show",
      result: value,
    }));
  });

const summarizeProjectContextRecord = (result: ProjectContextRecordResult) => ({
  delivery: result.delivery,
  noteId: result.note.id,
  projectId: result.note.projectId,
  receipt: result.receipt,
  sequence: result.note.sequence,
});

const readProjectContextBody = (context: CommandContext) => {
  if (context.io.stdin === undefined)
    throw new CliArgumentError("Project context notes require standard input.");
  return context.io.stdin({
    label: "project context note",
    maxBytes: MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES,
    maxChunks: 256,
  });
};

const parseProjectContextRecord = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id"]),
    new Set(["--body-stdin"]),
  );
  requirePositionals(
    parsed.positionals,
    1,
    "maia project context record <project-id> --body-stdin",
  );
  if (!parsed.flags.has("--body-stdin"))
    throw new CliArgumentError("Option '--body-stdin' is required.");
  const projectId = parsed.positionals[0];
  if (projectId === undefined) {
    throw new CliArgumentError("The project identifier is missing.");
  }
  const commandId = parsed.options.get("--command-id");
  return {
    projectId,
    ...(commandId === undefined ? {} : { commandId }),
  };
};

const runProjectContextRecord = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseProjectContextRecord(tokens);
    const result = yield* context.dependencies.recordProjectContext({
      ...parsed,
      body: yield* readProjectContextBody(context),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "project.context.record",
      result: summarizeProjectContextRecord(value),
    }));
  });

const runProjectContextList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
    requirePositionals(
      parsed.positionals,
      1,
      "maia project context list <project-id>",
    );
    const projectId = parsed.positionals[0];
    if (projectId === undefined) {
      throw new CliArgumentError("The project identifier is missing.");
    }
    const result = yield* context.dependencies.listProjectContext({
      afterCursor: readCursor(parsed.options.get("--after")),
      limit: readPageSize(parsed.options.get("--limit")),
      projectId,
    });
    return writeNodeResult(result, context, (value) => ({
      command: "project.context.list",
      result: value,
    }));
  });

const runProjectContextShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      1,
      "maia project context show <note-id>",
    );
    const noteId = parsed.positionals[0];
    if (noteId === undefined) {
      throw new CliArgumentError(
        "The project context note identifier is missing.",
      );
    }
    const result = yield* context.dependencies.showProjectContext(noteId);
    return writeNodeResult(result, context, (value) => ({
      command: "project.context.show",
      result: value,
    }));
  });

const runProjectContextCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [action, ...rest] = tokens;
  if (action === "record") return runProjectContextRecord(rest, context);
  if (action === "list") return runProjectContextList(rest, context);
  if (action === "show") return runProjectContextShow(rest, context);
  throw new CliArgumentError("Usage: maia project context <record|list|show>");
};

export const runProjectCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, ...rest] = tokens;
  if (
    subcommand === "create-preview" ||
    subcommand === "create-confirm" ||
    subcommand === "rename-preview" ||
    subcommand === "rename-confirm"
  )
    return runProjectMetadataCommand(tokens, context);
  if (subcommand === "add") return runProjectAdd(rest, context);
  if (subcommand === "context") return runProjectContextCommand(rest, context);
  if (subcommand === "guard") return runProjectGuardCommand(rest, context);
  if (subcommand === "list") return runProjectList(rest, context);
  if (subcommand === "show") return runProjectShow(rest, context);
  throw new CliArgumentError(
    "Usage: maia project <add|context|guard|list|show|create-preview|create-confirm|rename-preview|rename-confirm>",
  );
};

const runExecutionCatalog = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 0, "maia execution catalog");
    const operation = context.dependencies.readExecutionCatalog;
    if (operation === undefined) throw new Error("Missing execution client.");
    const result = yield* operation();
    return writeNodeResult(result, context, (value) => ({
      command: "execution.catalog",
      result: value,
    }));
  });

const EXECUTION_FILE_READ_USAGE =
  "maia execution file read <instance-id> <relative-path> --expected-revision <revision> [--command-id <id>]";

/** The file-read arguments; the revision stays raw until the call reads it. */
const parseExecutionFileRead = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision"]),
  );
  requirePositionals(parsed.positionals, 2, EXECUTION_FILE_READ_USAGE);
  const [instanceId, relativePath] = parsed.positionals;
  if (instanceId === undefined || relativePath === undefined) {
    throw new CliArgumentError(`Usage: ${EXECUTION_FILE_READ_USAGE}`);
  }
  return {
    commandId: parsed.options.get("--command-id"),
    expectedRevision: parsed.options.get("--expected-revision"),
    instanceId,
    relativePath,
  };
};

const runExecutionFileRead = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { commandId, expectedRevision, instanceId, relativePath } =
      parseExecutionFileRead(tokens);
    const operation = context.dependencies.readExecutionFile;
    if (operation === undefined)
      throw new Error("Missing execution file client.");
    const result = yield* operation({
      expectedRevision: readExpectedRevision(expectedRevision),
      instanceId,
      relativePath,
      ...(commandId === undefined ? {} : { commandId }),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "execution.file.read",
      result: value,
    }));
  });

const EXECUTION_COMMAND_RUN_USAGE =
  "maia execution command run <instance-id> --expected-revision <revision> [--command-id <id>] -- <absolute-executable> [arguments...]";

const readExecutionCommandRun = (
  tokens: readonly string[],
): RunExecutionCommandInput => {
  const separator = tokens.indexOf("--");
  if (separator < 0)
    throw new CliArgumentError(`Usage: ${EXECUTION_COMMAND_RUN_USAGE}`);
  const parsed = parseOptions(
    tokens.slice(0, separator),
    new Set(["--command-id", "--expected-revision"]),
  );
  requirePositionals(parsed.positionals, 1, EXECUTION_COMMAND_RUN_USAGE);
  const [instanceId] = parsed.positionals;
  const [executable, ...argv] = tokens.slice(separator + 1);
  if (instanceId === undefined || executable === undefined) {
    throw new CliArgumentError(`Usage: ${EXECUTION_COMMAND_RUN_USAGE}`);
  }
  const commandId = parsed.options.get("--command-id");
  return {
    argv,
    executable,
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    instanceId,
    ...(commandId === undefined ? {} : { commandId }),
  };
};

const runExecutionCommandRun = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.runExecutionCommand;
    if (operation === undefined) throw new Error("Missing execution client.");
    const result = yield* operation(readExecutionCommandRun(tokens));
    return writeNodeResult(result, context, (value) => ({
      command: "execution.command.run",
      result: value,
    }));
  });

const requiredPlacementIdentity = (
  value: string | undefined,
  message: string,
): string => {
  if (value !== undefined) return value;
  throw new CliArgumentError(message);
};

const placementCreateCommonOptions = [
  "--command-id",
  "--expected-instance-revision",
  "--expected-workspace-revision",
] as const;
const sessionPlacementCreateOptions = new Set([
  ...placementCreateCommonOptions,
  "--expected-session-revision",
]);
const attemptPlacementCreateOptions = new Set([
  ...placementCreateCommonOptions,
  "--expected-attempt-revision",
]);

const readSessionPlacementCreate = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, sessionPlacementCreateOptions);
  requirePositionals(
    parsed.positionals,
    2,
    "maia execution placement create session <session-id> <instance-id>",
  );
  const [sessionId, instanceId] = parsed.positionals;
  if (sessionId === undefined || instanceId === undefined)
    throw new CliArgumentError("The Session placement identity is incomplete.");
  const commandId = parsed.options.get("--command-id");
  return {
    ...(commandId === undefined ? {} : { commandId }),
    expectedFencingEpoch: "0" as const,
    expectedInstanceRevision: readExpectedRevision(
      parsed.options.get("--expected-instance-revision"),
    ),
    expectedPlacementRevision: "0" as const,
    expectedSessionRevision: readExpectedRevision(
      parsed.options.get("--expected-session-revision"),
    ),
    expectedWorkspaceRevision: readExpectedRevision(
      parsed.options.get("--expected-workspace-revision"),
    ),
    instanceId,
    sessionId,
  };
};

const readAttemptPlacementIdentity = (positionals: readonly string[]) => {
  const [runId, taskId, attemptId, instanceId] = positionals;
  return {
    attemptId: requiredPlacementIdentity(
      attemptId,
      "The Attempt identifier is missing.",
    ),
    instanceId: requiredPlacementIdentity(
      instanceId,
      "The instance identifier is missing.",
    ),
    runId: requiredPlacementIdentity(runId, "The Run identifier is missing."),
    taskId: requiredPlacementIdentity(
      taskId,
      "The Task identifier is missing.",
    ),
  };
};

const readAttemptPlacementCreate = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, attemptPlacementCreateOptions);
  requirePositionals(
    parsed.positionals,
    4,
    "maia execution placement create attempt <run-id> <task-id> <attempt-id> <instance-id>",
  );
  const identity = readAttemptPlacementIdentity(parsed.positionals);
  const commandId = parsed.options.get("--command-id");
  return {
    attemptId: identity.attemptId,
    ...(commandId === undefined ? {} : { commandId }),
    expectedAttemptRevision: readExpectedRevision(
      parsed.options.get("--expected-attempt-revision"),
    ),
    expectedFencingEpoch: "0" as const,
    expectedInstanceRevision: readExpectedRevision(
      parsed.options.get("--expected-instance-revision"),
    ),
    expectedPlacementRevision: "0" as const,
    expectedWorkspaceRevision: readExpectedRevision(
      parsed.options.get("--expected-workspace-revision"),
    ),
    instanceId: identity.instanceId,
    runId: identity.runId,
    taskId: identity.taskId,
  };
};

const readExecutionPlacementCreate = (
  kind: string | undefined,
  tokens: readonly string[],
) => {
  if (kind === "session") return readSessionPlacementCreate(tokens);
  if (kind === "attempt") return readAttemptPlacementCreate(tokens);
  throw new CliArgumentError("Placement kind must be session or attempt.");
};

const runExecutionPlacementCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const [kind, ...rest] = tokens;
    const operation = context.dependencies.createExecutionPlacement;
    if (operation === undefined) throw new Error("Missing placement client.");
    const result = yield* operation(readExecutionPlacementCreate(kind, rest));
    return writeNodeResult(result, context, (value) => ({
      command: "execution.placement.create",
      result: value,
    }));
  });

const runExecutionPlacementShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      2,
      "maia execution placement show <session|attempt> <owner-id>",
    );
    const [kind, ownerId] = parsed.positionals;
    if ((kind !== "session" && kind !== "attempt") || ownerId === undefined)
      throw new CliArgumentError("The placement lookup identity is invalid.");
    const operation = context.dependencies.showExecutionPlacement;
    if (operation === undefined) throw new Error("Missing placement client.");
    const result = yield* operation({ kind, ownerId });
    return writeNodeResult(result, context, (value) => ({
      command: "execution.placement.show",
      result: value,
    }));
  });

const runExecutionPlacement = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [operation, ...rest] = tokens;
  if (operation === "create") return runExecutionPlacementCreate(rest, context);
  if (operation === "show") return runExecutionPlacementShow(rest, context);
  throw new CliArgumentError("Usage: maia execution placement <create|show>");
};

const worktreeCommandId = (parsed: ParsedOptions) => {
  const commandId = parsed.options.get("--command-id");
  return commandId === undefined ? {} : { commandId };
};

const readExecutionWorktreeCreate = (tokens: readonly string[]) => {
  const usage =
    "maia execution worktree create <project-id> <repository-id> <base-revision> --expected-project-revision <revision> [--command-id <id>]";
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-project-revision"]),
  );
  requirePositionals(parsed.positionals, 3, usage);
  const [projectId, repositoryId, baseRevision] = parsed.positionals;
  if (
    projectId === undefined ||
    repositoryId === undefined ||
    baseRevision === undefined
  )
    throw new CliArgumentError(`Usage: ${usage}`);
  return {
    baseRevision,
    expectedProjectRevision: readRevisionOption(
      parsed.options.get("--expected-project-revision"),
      "--expected-project-revision",
    ),
    kind: "git-worktree" as const,
    projectId,
    repositoryId,
    ...worktreeCommandId(parsed),
  };
};

const runExecutionWorktreeCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.createExecutionWorktree;
    if (operation === undefined) throw new Error("Missing worktree client.");
    const result = yield* operation(readExecutionWorktreeCreate(tokens));
    return writeNodeResult(result, context, (value) => ({
      command: "execution.worktree.create",
      result: value,
    }));
  });

const readExecutionWorktreeImport = (tokens: readonly string[]) => {
  const usage =
    "maia execution worktree import <project-id> <repository-id> <root-path> --expected-project-revision <revision> [--command-id <id>]";
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-project-revision"]),
  );
  requirePositionals(parsed.positionals, 3, usage);
  const [projectId, repositoryId, rootPath] = parsed.positionals;
  if (
    projectId === undefined ||
    repositoryId === undefined ||
    rootPath === undefined
  )
    throw new CliArgumentError(`Usage: ${usage}`);
  return {
    expectedProjectRevision: readRevisionOption(
      parsed.options.get("--expected-project-revision"),
      "--expected-project-revision",
    ),
    kind: "git-worktree" as const,
    projectId,
    repositoryId,
    rootPath,
    ...worktreeCommandId(parsed),
  };
};

const runExecutionWorktreeImport = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.importExecutionWorktree;
    if (operation === undefined) throw new Error("Missing worktree client.");
    const result = yield* operation(readExecutionWorktreeImport(tokens));
    return writeNodeResult(result, context, (value) => ({
      command: "execution.worktree.import",
      result: value,
    }));
  });

const runExecutionWorktreeStatus = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      1,
      "maia execution worktree status <workspace-id>",
    );
    const workspaceId = parsed.positionals[0];
    if (workspaceId === undefined)
      throw new CliArgumentError("Workspace missing.");
    const operation = context.dependencies.showExecutionWorktreeStatus;
    if (operation === undefined) throw new Error("Missing worktree client.");
    const result = yield* operation(workspaceId);
    return writeNodeResult(result, context, (value) => ({
      command: "execution.worktree.status",
      result: value,
    }));
  });

const readExecutionWorktreeReconcile = (tokens: readonly string[]) => {
  const usage =
    "maia execution worktree reconcile <operation-id> --expected-operation-revision <revision> [--command-id <id>]";
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-operation-revision"]),
  );
  requirePositionals(parsed.positionals, 1, usage);
  const operationId = parsed.positionals[0];
  if (operationId === undefined) throw new CliArgumentError(`Usage: ${usage}`);
  return {
    expectedOperationRevision: readRevisionOption(
      parsed.options.get("--expected-operation-revision"),
      "--expected-operation-revision",
    ),
    operationId,
    ...worktreeCommandId(parsed),
  };
};

const runExecutionWorktreeReconcile = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.reconcileExecutionWorktree;
    if (operation === undefined) throw new Error("Missing worktree client.");
    const result = yield* operation(readExecutionWorktreeReconcile(tokens));
    return writeNodeResult(result, context, (value) => ({
      command: "execution.worktree.reconcile",
      result: value,
    }));
  });

const runExecutionWorktreeRemovePlan = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      1,
      "maia execution worktree remove plan <workspace-id>",
    );
    const workspaceId = parsed.positionals[0];
    if (workspaceId === undefined)
      throw new CliArgumentError("Workspace missing.");
    const operation = context.dependencies.planExecutionWorktreeRemove;
    if (operation === undefined) throw new Error("Missing worktree client.");
    const result = yield* operation(workspaceId);
    return writeNodeResult(result, context, (value) => ({
      command: "execution.worktree.remove.plan",
      result: value,
    }));
  });

const readExecutionWorktreeRemove = (tokens: readonly string[]) => {
  const usage =
    "maia execution worktree remove apply <workspace-id> <plan-id> --plan-digest <digest> --expected-workspace-revision <revision> [--command-id <id>]";
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-workspace-revision", "--plan-digest"]),
  );
  requirePositionals(parsed.positionals, 2, usage);
  const [workspaceId, planId] = parsed.positionals;
  const planDigest = parsed.options.get("--plan-digest");
  if (
    workspaceId === undefined ||
    planId === undefined ||
    planDigest === undefined
  )
    throw new CliArgumentError(`Usage: ${usage}`);
  return {
    expectedWorkspaceRevision: readRevisionOption(
      parsed.options.get("--expected-workspace-revision"),
      "--expected-workspace-revision",
    ),
    planDigest,
    planId,
    workspaceId,
    ...worktreeCommandId(parsed),
  };
};

const runExecutionWorktreeRemoveApply = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.removeExecutionWorktree;
    if (operation === undefined) throw new Error("Missing worktree client.");
    const result = yield* operation(readExecutionWorktreeRemove(tokens));
    return writeNodeResult(result, context, (value) => ({
      command: "execution.worktree.remove.apply",
      result: value,
    }));
  });

const runExecutionWorktreeRemove = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [operation, ...rest] = tokens;
  if (operation === "plan")
    return runExecutionWorktreeRemovePlan(rest, context);
  if (operation === "apply")
    return runExecutionWorktreeRemoveApply(rest, context);
  throw new CliArgumentError(
    "Usage: maia execution worktree remove <plan|apply>",
  );
};

const runExecutionWorktree = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [operation, ...rest] = tokens;
  if (operation === "create") return runExecutionWorktreeCreate(rest, context);
  if (operation === "import") return runExecutionWorktreeImport(rest, context);
  if (operation === "status") return runExecutionWorktreeStatus(rest, context);
  if (operation === "reconcile")
    return runExecutionWorktreeReconcile(rest, context);
  if (operation === "remove") return runExecutionWorktreeRemove(rest, context);
  throw new CliArgumentError(
    "Usage: maia execution worktree <create|import|status|reconcile|remove>",
  );
};

const runExecutionCheckpointShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      1,
      "maia execution checkpoint show <checkpoint-id>",
    );
    const checkpointId = parsed.positionals[0];
    if (checkpointId === undefined)
      throw new CliArgumentError("Checkpoint missing.");
    const operation = context.dependencies.showExecutionCheckpoint;
    if (operation === undefined) throw new Error("Missing checkpoint client.");
    const result = yield* operation(checkpointId);
    return writeNodeResult(result, context, (value) => ({
      command: "execution.checkpoint.show",
      result: value,
    }));
  });

const runExecutionCheckpointCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const usage =
      "maia execution checkpoint create <instance-id> --expected-instance-revision <revision> [--command-id <id>]";
    const parsed = parseOptions(
      tokens,
      new Set(["--command-id", "--expected-instance-revision"]),
    );
    requirePositionals(parsed.positionals, 1, usage);
    const instanceId = parsed.positionals[0];
    if (instanceId === undefined) throw new CliArgumentError(`Usage: ${usage}`);
    const operation = context.dependencies.createExecutionCheckpoint;
    if (operation === undefined) throw new Error("Missing checkpoint client.");
    const result = yield* operation({
      expectedInstanceRevision: readRevisionOption(
        parsed.options.get("--expected-instance-revision"),
        "--expected-instance-revision",
      ),
      instanceId,
      ...worktreeCommandId(parsed),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "execution.checkpoint.create",
      result: value,
    }));
  });

const runExecutionCheckpoint = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [operation, ...rest] = tokens;
  if (operation === "create")
    return runExecutionCheckpointCreate(rest, context);
  if (operation === "show") return runExecutionCheckpointShow(rest, context);
  throw new CliArgumentError("Usage: maia execution checkpoint <create|show>");
};

export const runExecutionCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "catalog") return runExecutionCatalog(rest, context);
  if (subcommand === "checkpoint") return runExecutionCheckpoint(rest, context);
  if (subcommand === "command" && rest[0] === "run") {
    return runExecutionCommandRun(rest.slice(1), context);
  }
  if (subcommand === "file" && rest[0] === "read") {
    return runExecutionFileRead(rest.slice(1), context);
  }
  if (subcommand === "placement") return runExecutionPlacement(rest, context);
  if (subcommand === "worktree") return runExecutionWorktree(rest, context);
  throw new CliArgumentError(
    "Usage: maia execution <catalog|checkpoint|command run|file read|placement|worktree>",
  );
};

const runWorkspaceList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--after", "--limit", "--project"]),
    );
    requirePositionals(
      parsed.positionals,
      0,
      "maia workspace list --project <project-id>",
    );
    const projectId = parsed.options.get("--project");
    if (projectId === undefined) {
      throw new CliArgumentError("Option '--project' is required.");
    }
    const result = yield* context.dependencies.listWorkspaces({
      afterCursor: readCursor(parsed.options.get("--after")),
      limit: readPageSize(parsed.options.get("--limit")),
      projectId,
    });
    return writeNodeResult(result, context, (value) => ({
      command: "workspace.list",
      result: value,
    }));
  });

const WORKSPACE_CONTEXT_REVISION_OPTIONS = new Set([
  "--command-id",
  "--expected-active-context-revision",
  "--expected-active-workspace-id",
  "--expected-context-revision",
  "--expected-workspace-revision",
]);

const readRequiredStringOption = (
  options: ReadonlyMap<string, string>,
  name: string,
): string => {
  const value = options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

const readWorkspaceContextPositionals = (
  positionals: readonly string[],
  usage: string,
) => {
  requirePositionals(positionals, 3, usage);
  const [workspaceId, projectId, repositoryId] = positionals;
  if (
    workspaceId === undefined ||
    projectId === undefined ||
    repositoryId === undefined
  )
    throw new CliArgumentError(`Usage: ${usage}`);
  return { projectId, repositoryId, workspaceId };
};

const parseWorkspaceContextMutation = (
  tokens: readonly string[],
  usage: string,
): {
  readonly input: AttachWorkspaceMembershipInput;
  readonly options: ReadonlyMap<string, string>;
} => {
  const parsed = parseOptions(tokens, WORKSPACE_CONTEXT_REVISION_OPTIONS);
  const identity = readWorkspaceContextPositionals(parsed.positionals, usage);
  const commandId = parsed.options.get("--command-id");
  return {
    input: {
      ...identity,
      expectedContextRevision: readRevisionOption(
        parsed.options.get("--expected-context-revision"),
        "--expected-context-revision",
      ),
      expectedWorkspaceRevision: readRevisionOption(
        parsed.options.get("--expected-workspace-revision"),
        "--expected-workspace-revision",
      ),
      ...(commandId === undefined ? {} : { commandId }),
    },
    options: parsed.options,
  };
};

const readWorkspaceSelection = (
  tokens: readonly string[],
  usage: string,
): SelectWorkspaceInput => {
  const parsed = parseWorkspaceContextMutation(tokens, usage);
  return {
    ...parsed.input,
    expectedActiveContextRevision: readRevisionOption(
      parsed.options.get("--expected-active-context-revision"),
      "--expected-active-context-revision",
    ),
    expectedActiveWorkspaceId: readRequiredStringOption(
      parsed.options,
      "--expected-active-workspace-id",
    ),
  };
};

const runWorkspaceMembershipAttach = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.attachWorkspaceMembership;
    if (operation === undefined) throw new Error("Missing Workspace client.");
    const result = yield* operation(
      parseWorkspaceContextMutation(
        tokens,
        "maia workspace membership attach <workspace-id> <project-id> <repository-id> --expected-workspace-revision <revision> --expected-context-revision <revision> [--command-id <id>]",
      ).input,
    );
    return writeNodeResult(result, context, (value) => ({
      command: "workspace.membership.attach",
      result: value,
    }));
  });

const runWorkspaceSelect = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.selectWorkspace;
    if (operation === undefined) throw new Error("Missing Workspace client.");
    const result = yield* operation(
      readWorkspaceSelection(
        tokens,
        "maia workspace select <workspace-id> <project-id> <repository-id> --expected-active-workspace-id <workspace-id> --expected-active-context-revision <revision> --expected-workspace-revision <revision> --expected-context-revision <revision> [--command-id <id>]",
      ),
    );
    return writeNodeResult(result, context, (value) => ({
      command: "workspace.select",
      result: value,
    }));
  });

const runWorkspaceContextShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 0, "maia workspace context show");
    const operation = context.dependencies.showWorkspaceContext;
    if (operation === undefined) throw new Error("Missing Workspace client.");
    const result = yield* operation();
    return writeNodeResult(result, context, (value) => ({
      command: "workspace.context.show",
      result: value,
    }));
  });

const runWorkspaceShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      1,
      "maia workspace show <workspace-id>",
    );
    const workspaceId = parsed.positionals[0];
    if (workspaceId === undefined) {
      throw new CliArgumentError("The workspace identifier is missing.");
    }
    const result = yield* context.dependencies.showWorkspace(workspaceId);
    return writeNodeResult(result, context, (value) => ({
      command: "workspace.show",
      result: value,
    }));
  });

const parseWorkspaceRepositoryAdd = (
  tokens: readonly string[],
): AttachRepositoryInput => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--name"]),
  );
  requirePositionals(parsed.positionals, 2, WORKSPACE_REPOSITORY_ADD_USAGE);
  const [workspaceId, path] = parsed.positionals;
  const expectedRevision = readExpectedRevision(
    parsed.options.get("--expected-revision"),
  );
  if (workspaceId === undefined || path === undefined) {
    throw new CliArgumentError("Workspace and repository are required.");
  }
  const commandId = parsed.options.get("--command-id");
  const name = parsed.options.get("--name");
  return {
    expectedRevision,
    path,
    workspaceId,
    ...(commandId === undefined ? {} : { commandId }),
    ...(name === undefined ? {} : { name }),
  };
};

const runWorkspaceRepositoryAdd = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseWorkspaceRepositoryAdd(tokens);
    const result = yield* context.dependencies.attachWorkspaceRepository(input);
    return writeNodeResult(result, context, (value) => ({
      command: "workspace.repo.add",
      result: summarizeRepositoryAttachment(value),
    }));
  });

const summarizeExecutionConfiguration = (
  result: WorkspaceExecutionConfigureResult,
) => ({
  ...(result.binding === undefined ? {} : { binding: result.binding }),
  delivery: result.delivery,
  receipt: result.receipt,
  resolution: result.resolution,
  workspaceId: result.workspace.id,
  workspaceRevision: result.workspace.revision,
});

const readExecutionSelection = (
  profileId: string | undefined,
  policyId: string | undefined,
): WorkspaceExecutionSelection => {
  if ((profileId === undefined) === (policyId === undefined)) {
    throw new CliArgumentError(
      "Exactly one of '--profile' or '--policy' is required.",
    );
  }
  return profileId === undefined
    ? { id: policyId ?? "", kind: "policy" }
    : { id: profileId, kind: "profile" };
};

const readExecutionMutation = (parsed: ParsedOptions, usage: string) => {
  requirePositionals(parsed.positionals, 1, usage);
  const workspaceId = parsed.positionals[0];
  if (workspaceId === undefined) {
    throw new CliArgumentError("The workspace identifier is missing.");
  }
  const commandId = parsed.options.get("--command-id");
  return {
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    workspaceId,
    ...(commandId === undefined ? {} : { commandId }),
  };
};

const readExecutionInput = (
  operation: "clear" | "set",
  tokens: readonly string[],
): ConfigureWorkspaceExecutionInput => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--expected-revision",
      ...(operation === "set" ? ["--policy", "--profile"] : []),
    ]),
  );
  const common = readExecutionMutation(
    parsed,
    operation === "set"
      ? "maia workspace execution set <workspace-id> (--profile <profile-id> | --policy <policy-id>) --expected-revision <revision> [--command-id <id>]"
      : "maia workspace execution clear <workspace-id> --expected-revision <revision> [--command-id <id>]",
  );
  return operation === "clear"
    ? { ...common, operation }
    : {
        ...common,
        operation,
        selection: readExecutionSelection(
          parsed.options.get("--profile"),
          parsed.options.get("--policy"),
        ),
      };
};

const runWorkspaceExecutionShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      1,
      "maia workspace execution show <workspace-id>",
    );
    const workspaceId = parsed.positionals[0];
    if (workspaceId === undefined) {
      throw new CliArgumentError("The workspace identifier is missing.");
    }
    const operation = context.dependencies.showWorkspaceExecution;
    if (operation === undefined) throw new Error("Missing execution client.");
    const result = yield* operation(workspaceId);
    return writeNodeResult(result, context, (value) => ({
      command: "workspace.execution.show",
      result: value,
    }));
  });

const runWorkspaceExecutionCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "show") return runWorkspaceExecutionShow(rest, context);
  if (subcommand === "set" || subcommand === "clear") {
    const operation = context.dependencies.configureWorkspaceExecution;
    if (operation === undefined) throw new Error("Missing execution client.");
    return Effect.map(
      operation(readExecutionInput(subcommand, rest)),
      (result) =>
        writeNodeResult(result, context, (value) => ({
          command: "workspace.execution.configure",
          result: summarizeExecutionConfiguration(value),
        })),
    );
  }
  throw new CliArgumentError(
    "Usage: maia workspace execution <show|set|clear>",
  );
};

export const runWorkspaceCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "context" && rest[0] === "show") {
    return runWorkspaceContextShow(rest.slice(1), context);
  }
  if (subcommand === "list") return runWorkspaceList(rest, context);
  if (subcommand === "execution") {
    return runWorkspaceExecutionCommand(rest, context);
  }
  if (subcommand === "membership" && rest[0] === "attach") {
    return runWorkspaceMembershipAttach(rest.slice(1), context);
  }
  if (subcommand === "select") return runWorkspaceSelect(rest, context);
  if (subcommand === "show") return runWorkspaceShow(rest, context);
  if (subcommand === "repo" && rest[0] === "add") {
    return runWorkspaceRepositoryAdd(rest.slice(1), context);
  }
  throw new CliArgumentError(
    "Usage: maia workspace <context show|list|membership attach|select|show|repo add|execution>",
  );
};

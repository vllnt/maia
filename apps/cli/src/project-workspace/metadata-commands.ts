import {
  projectArchiveConfirmParametersSchema,
  projectArchivePreviewParametersSchema,
  projectCreateConfirmParametersSchema,
  projectCreatePreviewParametersSchema,
  projectRenameConfirmParametersSchema,
  projectRenamePreviewParametersSchema,
  projectRestoreConfirmParametersSchema,
  projectRestorePreviewParametersSchema,
  protocolErrorSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  reportError,
  runInputTwoPhase,
  writeSuccess,
} from "../command-line/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import {
  formatProjectMetadataResult,
  type ProjectMetadataResult,
} from "./output/index.js";

const recoveryFor = (code: string, parameters: unknown) =>
  code === "outcome_unknown" &&
  typeof parameters === "object" &&
  parameters !== null &&
  "commandId" in parameters &&
  "proof" in parameters &&
  typeof parameters.commandId === "string"
    ? { recovery: { commandId: parameters.commandId } }
    : {};

/**
 * Archive and restore keep the Node's own refusal (`storage_conflict`): it
 * names the Sessions that block an archive, or the archived Project. Every
 * other failure, and every create or rename failure, keeps the generic text.
 */
const writeResponse = (
  response: CliNodeResult<ProjectMetadataResult>,
  context: CommandContext,
  options: { readonly nodeMessage?: boolean; readonly parameters?: unknown },
) => {
  const { nodeMessage = false, parameters } = options;
  if (!response.ok) {
    const error = protocolErrorSchema.parse(response.error);
    return reportError(
      nodeMessage && error.code === "storage_conflict"
        ? error
        : { ...error, message: "Project operation failed." },
      {
        ...context,
        ...(response.recovery === undefined
          ? recoveryFor(error.code, parameters)
          : { recovery: response.recovery }),
      },
    );
  }
  writeSuccess(
    { command: response.value.method, result: response.value },
    context,
    formatProjectMetadataResult,
  );
  return 0;
};

const reportFailure = (context: CommandContext) => (error: unknown) =>
  Effect.sync(() =>
    reportError(
      {
        code:
          error instanceof CliArgumentError
            ? "invalid_argument"
            : "internal_error",
        message:
          error instanceof CliArgumentError
            ? error.message
            : "Project command failed.",
        retryable: false,
      },
      context,
    ),
  );

/** `maia project create`: a new Project after a preview. */
export const runProjectCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runInputTwoPhase({
    confirm: context.dependencies.confirmProjectCreate,
    confirmSchema: projectCreateConfirmParametersSchema,
    context,
    label: "Project input",
    preview: context.dependencies.previewProjectCreate,
    previewOnly: ["projectId"],
    previewSchema: projectCreatePreviewParametersSchema,
    tokens,
    write: (result) => writeResponse(result, context, {}),
  }).pipe(Effect.catch(reportFailure(context)));

/** `maia project rename`: a new name after a preview. */
export const runProjectRename = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runInputTwoPhase({
    confirm: context.dependencies.confirmProjectRename,
    confirmSchema: projectRenameConfirmParametersSchema,
    context,
    label: "Project input",
    preview: context.dependencies.previewProjectRename,
    previewSchema: projectRenamePreviewParametersSchema,
    tokens,
    write: (result) => writeResponse(result, context, {}),
  }).pipe(Effect.catch(reportFailure(context)));

/** `maia project archive`: off the list and closed to new Sessions, after a preview. */
export const runProjectArchive = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runInputTwoPhase({
    confirm: context.dependencies.confirmProjectArchive,
    confirmSchema: projectArchiveConfirmParametersSchema,
    context,
    label: "Project input",
    preview: context.dependencies.previewProjectArchive,
    previewOnly: ["name"],
    previewSchema: projectArchivePreviewParametersSchema,
    tokens,
    write: (result) => writeResponse(result, context, { nodeMessage: true }),
  }).pipe(Effect.catch(reportFailure(context)));

/** `maia project restore`: an archived Project back under its ID, after a preview. */
export const runProjectRestore = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runInputTwoPhase({
    confirm: context.dependencies.confirmProjectRestore,
    confirmSchema: projectRestoreConfirmParametersSchema,
    context,
    label: "Project input",
    preview: context.dependencies.previewProjectRestore,
    previewOnly: ["name"],
    previewSchema: projectRestorePreviewParametersSchema,
    tokens,
    write: (result) => writeResponse(result, context, { nodeMessage: true }),
  }).pipe(Effect.catch(reportFailure(context)));

import {
  projectCreateConfirmParametersSchema,
  projectCreatePreviewParametersSchema,
  projectRenameConfirmParametersSchema,
  projectRenamePreviewParametersSchema,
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

const writeResponse = (
  response: CliNodeResult<ProjectMetadataResult>,
  parameters: unknown,
  context: CommandContext,
) => {
  if (!response.ok) {
    const error = protocolErrorSchema.parse(response.error);
    return reportError(
      {
        code: error.code,
        message: "Project operation failed.",
        retryable: error.retryable,
      },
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
    describe: (preview) =>
      formatProjectMetadataResult({ command: preview.method, result: preview }),
    label: "Project input",
    preview: context.dependencies.previewProjectCreate,
    previewOnly: ["projectId"],
    previewSchema: projectCreatePreviewParametersSchema,
    question: "Create this Project?",
    tokens,
    write: (result) => writeResponse(result, undefined, context),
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
    describe: (preview) =>
      formatProjectMetadataResult({ command: preview.method, result: preview }),
    label: "Project input",
    preview: context.dependencies.previewProjectRename,
    previewSchema: projectRenamePreviewParametersSchema,
    question: "Rename this Project?",
    tokens,
    write: (result) => writeResponse(result, undefined, context),
  }).pipe(Effect.catch(reportFailure(context)));

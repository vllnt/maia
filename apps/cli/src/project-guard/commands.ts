import {
  projectGuardConfirmParametersSchema,
  type ProjectGuardPreviewResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { onHolder } from "../address-space/index.js";
import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  parseOptions,
  readPipedPreview,
  readTwoPhaseMode,
  requirePositionals,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  writeNodeResult,
} from "../command-line/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import { GUARD_OPTIONS, readGuardPreview, readGuardShow } from "./input.js";
import {
  formatProjectGuardResult,
  type ProjectGuardResult,
} from "./output/index.js";

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<ProjectGuardResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatProjectGuardResult,
    });

/** `maia project guard show <project-id>`: a Project's Session fan-out guards. */
export const runProjectGuardShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const show = context.dependencies.showProjectGuard;
    if (show === undefined)
      return yield* Effect.die(new Error("Missing Project guard client."));
    return write(context)(yield* show(readGuardShow(tokens)));
  });

/** The confirmation fields of a guard preview; `current` is preview-side. */
const confirmGuardParameters = (preview: object) =>
  confirmParameters(projectGuardConfirmParametersSchema, preview, ["current"]);

/** What a person reads before confirming new guards at a terminal. */
const GUARD_PROMPT = {
  describe: (preview: ProjectGuardPreviewResult): string =>
    formatProjectGuardResult({ command: preview.method, result: preview }),
  question: "Set these guards?",
};

/**
 * Confirms a piped guard preview on the Node that holds the Project it
 * names: the Project ID arrives on standard input, so no route sees it.
 */
const confirmPipedGuards = (context: CommandContext): CommandEffect =>
  Effect.flatMap(
    Effect.flatMap(readPipedPreview(context), confirmGuardParameters),
    (confirmation) =>
      onHolder(
        context,
        { id: confirmation.projectId, kind: "project" },
        (bound) => {
          const confirm = bound.dependencies.confirmProjectGuard;
          if (confirm === undefined)
            return Effect.fail(
              new CliArgumentError("Project guards are unavailable."),
            );
          return Effect.map(confirm(confirmation), write(bound));
        },
      ),
  );

/**
 * `maia project guard set <project-id>`: the Node previews the new guards,
 * then a person confirms, or `--confirm-stdin` confirms a piped preview on
 * the Node that holds the Project it names.
 */
export const runProjectGuardSet = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      GUARD_OPTIONS,
      new Set(TWO_PHASE_FLAGS),
    );
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "confirm-stdin") {
      requirePositionals(parsed.positionals, 0);
      return yield* confirmPipedGuards(context);
    }
    const { confirmProjectGuard, previewProjectGuard } = context.dependencies;
    if (confirmProjectGuard === undefined || previewProjectGuard === undefined)
      return yield* new CliArgumentError("Project guards are unavailable.");
    return yield* runTwoPhase({
      confirm: (preview) =>
        Effect.flatMap(confirmGuardParameters(preview), confirmProjectGuard),
      context,
      mode,
      preview: () =>
        Effect.flatMap(readGuardPreview(parsed), previewProjectGuard),
      prompt: GUARD_PROMPT,
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });

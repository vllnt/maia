import {
  turnSteerConfirmParametersSchema,
  type TurnSteerConfirmResult,
  type TurnSteerPreviewResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  type ParsedOptions,
  parseOptions,
  readRevisionOption,
  requestedTwoPhaseMode,
  requirePositionals,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  type TwoPhaseMode,
  writeNodeResult,
} from "../../../command-line/index.js";
import {
  type CliNodeResult,
  commandIdentifier,
} from "../../../local-node/index.js";
import type { TurnSteer } from "../client/index.js";
import type { CliTurnSteer, CliTurnSteerPreview } from "../output/index.js";
import {
  formatTurnSteer,
  formatTurnSteerPreview,
  summarizeTurnMutation,
} from "../output/index.js";

import { readTurnPrompt } from "./send.js";

type Confirmed = TurnSteerConfirmResult;

/**
 * The prompt arrives on standard input, so no person can answer a prompt:
 * `--prompt-stdin --dry-run` previews, `--confirm-stdin` confirms that preview
 * piped back, and `--prompt-stdin --yes` does both.
 */
const readSteerMode = (
  flags: ReadonlySet<string>,
): Exclude<TwoPhaseMode, "prompt"> => {
  const mode = requestedTwoPhaseMode(flags);
  const prompt = flags.has("--prompt-stdin");
  if (mode === "confirm-stdin" && prompt)
    throw new CliArgumentError(
      "Use one of '--prompt-stdin' or '--confirm-stdin'.",
    );
  if (mode === undefined)
    throw new CliArgumentError(
      "Preview with '--prompt-stdin --dry-run', pipe that preview to '--confirm-stdin', or confirm at once with '--prompt-stdin --yes'.",
    );
  if (mode !== "confirm-stdin" && !prompt)
    throw new CliArgumentError("Option '--prompt-stdin' is required.");
  return mode;
};

/** A piped preview carries its turn, prompt, revision and command ID. */
const requirePipedAlone = ({ options, positionals }: ParsedOptions): void => {
  if (positionals.length > 0 || options.size > 0)
    throw new CliArgumentError(
      "A piped preview carries its turn, prompt, revision and command ID: give '--confirm-stdin' alone.",
    );
};

const summarizeSteer = (value: Confirmed): CliTurnSteer => ({
  command: "turn.steer.confirm",
  result: {
    ...summarizeTurnMutation(value),
    path: value.path,
    sourceState: value.source.state,
    sourceTurnId: value.source.id,
  },
});

const previewSteer = (
  parsed: ParsedOptions,
  context: CommandContext,
  previewTurnSteer: TurnSteer["previewTurnSteer"],
) =>
  Effect.gen(function* () {
    const commandId = yield* commandIdentifier(
      parsed.options.get("--command-id"),
    );
    const expectedRevision = readRevisionOption(
      parsed.options.get("--expected-session-revision"),
      "--expected-session-revision",
    );
    const prompt = yield* readTurnPrompt(context);
    return yield* previewTurnSteer({
      commandId,
      expectedRevision,
      input: { text: prompt, type: "text" },
      turnId: parsed.positionals[0] ?? "",
    });
  });

const writeSteerConfirm = (
  result: CliNodeResult<Confirmed>,
  context: CommandContext,
) =>
  writeNodeResult(result, context, {
    toResult: summarizeSteer,
    toText: formatTurnSteer,
  });

const writeSteerPreview = (
  result: CliNodeResult<TurnSteerPreviewResult>,
  context: CommandContext,
) =>
  writeNodeResult(result, context, {
    toResult: (value): CliTurnSteerPreview => ({
      command: "turn.steer.preview",
      result: value,
    }),
    toText: formatTurnSteerPreview,
  });

/**
 * `maia session turn steer <turn-id> --expected-session-revision <revision>
 * --prompt-stdin`: a preview, then a confirmation that sends the prompt as the
 * next turn and ends the running one. The preview names the path the executor
 * takes; the fallback discards the running turn's in-flight work, so the Node
 * refuses it until a person has confirmed that preview.
 */
export const runTurnSteer = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-session-revision"]),
    new Set([...TWO_PHASE_FLAGS, "--prompt-stdin"]),
  );
  const mode = readSteerMode(parsed.flags);
  const { confirmTurnSteer, previewTurnSteer } = context.dependencies;
  if (confirmTurnSteer === undefined || previewTurnSteer === undefined)
    throw new CliArgumentError("Turn steer is unavailable.");
  if (mode === "confirm-stdin") requirePipedAlone(parsed);
  else requirePositionals(parsed.positionals, 1);
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(turnSteerConfirmParametersSchema, preview, ["path"]),
        confirmTurnSteer,
      ),
    context,
    mode,
    preview: () => previewSteer(parsed, context, previewTurnSteer),
    writeConfirm: (result) => writeSteerConfirm(result, context),
    writePreview: (result) => writeSteerPreview(result, context),
  });
};

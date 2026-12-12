import {
  type LocalNodeClient,
  sessionPauseConfirmParametersSchema,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  fields,
  type NodeResultPresenter,
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  readOptionalRevision,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import {
  changeAtRevision,
  type CliNodeEffect,
  commandIdentifier,
} from "../local-node/index.js";

import type { GoalCliDependencies } from "./client.js";
import { NO_GOAL } from "./commands.js";

type PauseNode = Pick<
  GoalCliDependencies,
  "confirmSessionPause" | "previewSessionPause" | "showGoal"
>;
type Previewed = Awaited<ReturnType<LocalNodeClient["previewSessionPause"]>>;
type Confirmed = Awaited<ReturnType<LocalNodeClient["confirmSessionPause"]>>;

/** The part of the CLI's context the pause leaf reads: where it writes and the Node it addresses. */
export type PauseContext = OutputContext & {
  readonly dependencies: Partial<PauseNode>;
};

const OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--expected-revision"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const nodeOf = (context: PauseContext): PauseNode => {
  const { confirmSessionPause, previewSessionPause, showGoal } =
    context.dependencies;
  if (
    confirmSessionPause === undefined ||
    previewSessionPause === undefined ||
    showGoal === undefined
  )
    throw new CliArgumentError("Session pause is unavailable.");
  return { confirmSessionPause, previewSessionPause, showGoal };
};

const turnsText = (turns: Previewed["turns"]): string =>
  turns.length === 0
    ? "none"
    : turns
        .map(({ sessionId, turnId }) => `${turnId} (${sessionId})`)
        .join(", ");

const previewText = (preview: Previewed): string =>
  fields([
    ["Session", preview.sessionId],
    ["Goal", `${preview.goal.state} -> paused`],
    ["Revision", preview.expectedRevision],
    ["Interrupts", turnsText(preview.turns)],
    ["Command", preview.commandId],
    ["Valid until", preview.validUntil],
  ]);

const previewed: NodeResultPresenter<
  Previewed,
  { readonly command: "session.pause.preview"; readonly result: Previewed }
> = {
  toResult: (value) => ({ command: "session.pause.preview", result: value }),
  toText: ({ result }) => previewText(result),
};

const confirmed: NodeResultPresenter<
  Confirmed,
  { readonly command: "session.pause.confirm"; readonly result: Confirmed }
> = {
  toResult: (value) => ({ command: "session.pause.confirm", result: value }),
  toText: ({ result }) =>
    fields([
      ["Session", result.goal.sessionId],
      ["Goal", result.goal.state],
      ["Revision", result.goal.revision],
      ["Interrupted", turnsText(result.interrupted)],
      ["Receipt", result.receipt.receiptId],
      ["Delivery", result.delivery],
    ]),
};

/**
 * The preview, at the revision the person named or else the goal's current
 * one, read before the preview so the person confirms what the Node compared.
 */
const previewPause = (
  { previewSessionPause, showGoal }: PauseNode,
  parsed: ParsedOptions,
): CliNodeEffect<Previewed> => {
  requirePositionals(parsed.positionals, 1);
  const [sessionId = ""] = parsed.positionals;
  const named = readOptionalRevision(parsed.options);
  return Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      changeAtRevision(named, {
        change: (expectedRevision) =>
          previewSessionPause({
            commandId,
            expectedRevision,
            sessionId,
          }),
        read: () => showGoal({ sessionId }),
        retry: `session pause ${sessionId}`,
        revisionOf: ({ goal }) =>
          goal === null
            ? { error: NO_GOAL, ok: false }
            : { ok: true, value: goal.revision },
      }),
  );
};

/** The two-phase mode; a piped preview carries everything, so it takes no other input. */
const readMode = (parsed: ParsedOptions, context: PauseContext) => {
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (
    mode === "confirm-stdin" &&
    (parsed.positionals.length > 0 || parsed.options.size > 0)
  )
    throw new CliArgumentError(
      "A piped preview carries its Session, revision and command ID: give '--confirm-stdin' alone.",
    );
  return mode;
};

/**
 * `maia session pause <session-id>`: the Node previews the goal and the open
 * turns a pause stops, then a person confirms. Until a person resumes the
 * goal, the Session's agents add no turn and no child. Without
 * `--expected-revision` it reads the goal's revision before the preview.
 */
export const runSessionPause = (
  tokens: readonly string[],
  context: PauseContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, OPTIONS);
  const mode = readMode(parsed, context);
  const node = nodeOf(context);
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(sessionPauseConfirmParametersSchema, preview, [
          "goal",
          "turns",
        ]),
        node.confirmSessionPause,
      ),
    context,
    mode,
    preview: () => previewPause(node, parsed),
    prompt: {
      describe: previewText,
      question: "Pause this goal and its agents?",
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};

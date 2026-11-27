import {
  type LocalNodeCallResult,
  sessionPauseConfirmParametersSchema,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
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
  readExpectedRevision,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import { type CliNodeCall, commandIdentifier } from "../local-node/index.js";

type Previewed = LocalNodeCallResult<"session.pause.preview">;
type Confirmed = LocalNodeCallResult<"session.pause.confirm">;

/** The part of the CLI's context the pause leaf reads: where it writes and the Node it addresses. */
export type PauseContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

const OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--expected-revision"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const callOf = (context: PauseContext): CliNodeCall => {
  const { call } = context.dependencies;
  if (call === undefined)
    throw new CliArgumentError("Session pause is unavailable.");
  return call;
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

const readPause = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  const [sessionId = ""] = parsed.positionals;
  const expectedRevision = readExpectedRevision(
    parsed.options.get("--expected-revision"),
  );
  return Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({ commandId, expectedRevision, sessionId }),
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
 * `maia session pause <session-id> --expected-revision <revision>`: the Node
 * previews the goal and the open turns a pause stops, then a person
 * confirms. Until a person resumes the goal, the Session's agents add no
 * turn and no child.
 */
export const runSessionPause = (
  tokens: readonly string[],
  context: PauseContext,
): Effect.Effect<number, CliArgumentError, Crypto.Crypto> => {
  const parsed = parseOptionsWith(tokens, OPTIONS);
  const mode = readMode(parsed, context);
  const call = callOf(context);
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(sessionPauseConfirmParametersSchema, preview, [
          "goal",
          "turns",
        ]),
        (confirmation) => call("session.pause.confirm", confirmation),
      ),
    context,
    mode,
    preview: () =>
      Effect.flatMap(readPause(parsed), (pause) =>
        call("session.pause.preview", pause),
      ),
    prompt: {
      describe: previewText,
      question: "Pause this goal and its agents?",
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};

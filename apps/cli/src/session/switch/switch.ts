import {
  type LocalNodeCallParameters,
  type LocalNodeCallResult,
  sessionSwitchConfirmParametersSchema,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import {
  fields,
  type NodeResultPresenter,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../../command-line/two-phase/index.js";
import {
  type CliNodeEffect,
  commandIdentifier,
} from "../../local-node/index.js";
import {
  type ForkContext,
  type Forked,
  startAndHandOff,
  wireSuccessor,
} from "../fork/index.js";

type Preview = LocalNodeCallResult<"session.switch.preview">;
type Confirmed = LocalNodeCallResult<"session.switch.confirm">;
type Target = LocalNodeCallParameters<"session.switch.preview">["target"];
type Wired = ReturnType<typeof wireSuccessor>;

/** What a switch reports: what a fork reports, the new Session's binding and the receipt of its creation. */
type Switched = Forked & {
  readonly connectionId?: string;
  readonly executor?: string;
  readonly model?: string;
  readonly receiptId: string;
};

const SWITCH_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--connection", "--executor", "--model"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

/** What `--executor`, `--connection` and `--model` name, at least one. */
const readTarget = (options: ReadonlyMap<string, string>): Target => {
  const executor = options.get("--executor");
  const connectionId = options.get("--connection");
  const model = options.get("--model");
  if (
    executor === undefined &&
    connectionId === undefined &&
    model === undefined
  )
    throw new CliArgumentError(
      "Name what to switch to: '--executor', '--connection' or '--model'.",
    );
  return {
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(executor === undefined ? {} : { executor }),
    ...(model === undefined ? {} : { model }),
  };
};

/** A piped preview carries its Session, target and command ID. */
const requirePipedAlone = ({ options, positionals }: ParsedOptions): void => {
  if (positionals.length > 0 || options.size > 0)
    throw new CliArgumentError(
      "A piped preview carries its Session, target and command ID: give '--confirm-stdin' alone.",
    );
};

const previewSwitch = (
  dependencies: Wired,
  { options, positionals }: ParsedOptions,
): CliNodeEffect<Preview> => {
  requirePositionals(positionals, 1);
  const target = readTarget(options);
  return Effect.flatMap(
    commandIdentifier(options.get("--command-id")),
    (commandId) =>
      dependencies.call("session.switch.preview", {
        commandId,
        sessionId: positionals[0] ?? "",
        target,
      }),
  );
};

const withBinding = (
  forked: Forked,
  { receipt, session: { executor } }: Confirmed,
): Switched => ({
  ...forked,
  ...(executor?.connectionId === undefined
    ? {}
    : { connectionId: executor.connectionId }),
  ...(executor === undefined ? {} : { executor: executor.kind }),
  ...(executor?.model === undefined ? {} : { model: executor.model }),
  receiptId: receipt.receiptId,
});

/** Creates the successor under its receipt, starts it and hands the source's turns over. */
const confirmSwitch = (
  dependencies: Wired,
  confirmation: LocalNodeCallParameters<"session.switch.confirm">,
): CliNodeEffect<Switched> =>
  Effect.gen(function* () {
    const switched = yield* dependencies.call(
      "session.switch.confirm",
      confirmation,
    );
    if (!switched.ok) return switched;
    const handedOff = yield* startAndHandOff(
      dependencies,
      confirmation.commandId,
      switched.value,
    );
    return handedOff.ok
      ? { ok: true, value: withBinding(handedOff.value, switched.value) }
      : handedOff;
  });

/** What a person reads before confirming; the proof stays out of human text and in `--json`, for the confirmation. */
const previewText = (preview: Preview): string =>
  fields([
    ["Session", preview.sessionId],
    ["Executor", preview.target.executor],
    ["Connection", preview.target.connectionId],
    ["Model", preview.target.model],
    ["Path", preview.path],
    ["Command", preview.commandId],
    ["Revision", preview.expectedRevision],
    ["Valid until", preview.validUntil],
  ]);

const switchedText = (switched: Switched): string =>
  fields([
    ["Session", switched.sessionId],
    ["Source", switched.sourceSessionId],
    ["Executor", switched.executor],
    ["Connection", switched.connectionId],
    ["Model", switched.model],
    ["Path", switched.path],
    ["Turn", switched.turnId],
    ["Delivery", switched.delivery],
    ["Receipt", switched.receiptId],
  ]);

const previewed: NodeResultPresenter<
  Preview,
  { readonly command: "session.switch.preview"; readonly result: Preview }
> = {
  toResult: (value) => ({ command: "session.switch.preview", result: value }),
  toText: ({ result }) => previewText(result),
};

const confirmed: NodeResultPresenter<
  Switched,
  { readonly command: "session.switch.confirm"; readonly result: Switched }
> = {
  toResult: (value) => ({ command: "session.switch.confirm", result: value }),
  toText: ({ result }) => switchedText(result),
};

/**
 * `maia session switch <session-id> [--executor <id>] [--connection <id>]
 * [--model <id>]`: a preview, then a confirmation that moves the Session to
 * a new Session on the executor, account or model named, carrying its turns
 * over. The source Session keeps its binding and its history.
 */
export const runSessionSwitch = (
  tokens: readonly string[],
  context: ForkContext,
): Effect.Effect<number, CliArgumentError, Crypto.Crypto> => {
  const parsed = parseOptionsWith(tokens, SWITCH_OPTIONS);
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin") requirePipedAlone(parsed);
  const dependencies = wireSuccessor(context.dependencies, "Session switch");
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(sessionSwitchConfirmParametersSchema, preview, [
          "path",
        ]),
        (confirmation) => confirmSwitch(dependencies, confirmation),
      ),
    context,
    mode,
    preview: () => previewSwitch(dependencies, parsed),
    prompt: {
      describe: previewText,
      question:
        "Switch to a new Session on this binding? The source Session stays as it is.",
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};

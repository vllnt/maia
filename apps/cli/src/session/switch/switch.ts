import {
  type SessionSwitchConfirmParameters,
  sessionSwitchConfirmParametersSchema,
  type SessionSwitchConfirmResult,
  type SessionSwitchPreviewParameters,
  type SessionSwitchPreviewResult,
} from "@maiaos/sdk";
import { SUCCESSOR_RUNNING_DEADLINE_MILLISECONDS } from "@maiaos/sdk/node/effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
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
  type CliNodeResult,
  commandIdentifier,
} from "../../local-node/index.js";
import {
  type ForkContext,
  type Forked,
  refuseProposal,
  requirePipedAlone,
  type SessionBranching,
  startAndHandOff,
  wireSuccessor,
} from "../fork/index.js";

type Preview = SessionSwitchPreviewResult;
type Confirmed = SessionSwitchConfirmResult;
type Target = SessionSwitchPreviewParameters["target"];
type SwitchOperations = Pick<
  SessionBranching,
  "confirmSessionSwitch" | "previewSessionSwitch"
>;
type Wired = ReturnType<typeof wireSuccessor> & SwitchOperations;

/** What a switch needs of the CLI's context: a fork's, and the switch's preview and confirmation. */
type SwitchContext = ForkContext & {
  readonly dependencies: Partial<SwitchOperations>;
};

/** What a switch reports: what a fork reports, the Session's binding, mode and whether a Goal carried over. */
type Switched = Forked & {
  readonly connectionId?: string;
  readonly executor?: string;
  readonly goalCarried?: boolean;
  readonly mode?: "in-place" | "new-session";
  readonly model?: string;
};

const SWITCH_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--connection", "--harness", "--model"]),
  allowedFlags: new Set([...TWO_PHASE_FLAGS, "--new-session"]),
  repeatable: new Set(),
};

/** What `--harness`, `--connection` and `--model` name, at least one. */
const readTarget = (options: ReadonlyMap<string, string>): Target => {
  const executor = options.get("--harness");
  const connectionId = options.get("--connection");
  const model = options.get("--model");
  if (
    executor === undefined &&
    connectionId === undefined &&
    model === undefined
  )
    throw new CliArgumentError(
      "Name what to switch to: '--harness', '--connection' or '--model'.",
    );
  return {
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(executor === undefined ? {} : { executor }),
    ...(model === undefined ? {} : { model }),
  };
};

const previewSwitch = (
  dependencies: Wired,
  { flags, options, positionals }: ParsedOptions,
): CliNodeEffect<Preview> => {
  requirePositionals(positionals, 1);
  const target = readTarget(options);
  const newSession = flags.has("--new-session");
  return Effect.flatMap(
    commandIdentifier(options.get("--command-id")),
    (commandId) =>
      dependencies.previewSessionSwitch({
        commandId,
        ...(newSession ? {} : { mode: "in-place" as const }),
        sessionId: positionals[0] ?? "",
        target,
      }),
  );
};

const bindingFields = (e: Confirmed["session"]["executor"]) => ({
  ...(e?.connectionId ? { connectionId: e.connectionId } : {}),
  ...(e ? { executor: e.kind } : {}),
  ...(e?.model ? { model: e.model } : {}),
});

const withBinding = (forked: Forked, c: Confirmed): Switched => ({
  ...forked,
  ...bindingFields(c.session.executor),
  ...(c.goalCarried ? { goalCarried: true } : {}),
  ...(c.mode ? { mode: c.mode } : {}),
});

const inPlaceValue = (r: Confirmed): Switched => ({
  ...bindingFields(r.session.executor),
  ...(r.session.worktree ? { branch: r.session.worktree.branch } : {}),
  delivery: r.delivery,
  ...(r.goalCarried ? { goalCarried: true } : {}),
  mode: "in-place",
  path: r.path,
  receiptId: r.receipt.receiptId,
  sessionId: r.session.id,
  sourceSessionId: r.sourceSessionId,
});

const launchFailedError = (
  sessionId: string,
  state: string,
  receiptId: string,
) => ({
  error: {
    code: "storage_conflict" as const,
    message: `Switch committed (receipt ${receiptId}), but Session ${sessionId} is ${state}, not running; run 'maia session resume ${sessionId}'.`,
    retryable: state === "starting",
  },
  ok: false as const,
});

/**
 * Whether a launch the confirmation ran left the Session failed. One that
 * moved it a single revision past its preview launched nothing: it edited
 * the model of a Session already failed, which it keeps failed.
 */
const launchFailed = (switched: Confirmed, expectedRevision: string) =>
  switched.session.state === "failed" &&
  BigInt(switched.session.revision) > BigInt(expectedRevision) + 1n;

const finishInPlace = (
  wired: Wired,
  switched: Confirmed,
  expectedRevision: string,
): CliNodeEffect<Switched> =>
  Effect.gen(function* () {
    const { receipt, session } = switched;
    if (launchFailed(switched, expectedRevision))
      return launchFailedError(session.id, session.state, receipt.receiptId);
    if (session.state === "starting") {
      const awaited = yield* wired.awaitSessionRunning({
        deadlineMilliseconds: SUCCESSOR_RUNNING_DEADLINE_MILLISECONDS,
        sessionId: session.id,
      });
      if (!awaited.ok) return awaited;
      if (awaited.value.state !== "running")
        return launchFailedError(
          session.id,
          awaited.value.state,
          receipt.receiptId,
        );
    }
    return { ok: true, value: inPlaceValue(switched) };
  });

const confirmInPlace = (
  wired: Wired,
  input: SessionSwitchConfirmParameters,
): CliNodeEffect<Switched> =>
  Effect.gen(function* () {
    const switched = yield* wired.confirmSessionSwitch(input);
    return switched.ok
      ? yield* finishInPlace(wired, switched.value, input.expectedRevision)
      : switched;
  });

/**
 * Switches in place or creates a successor with `--new-session`, each
 * through `session.switch.confirm`, which checks the preview's proof,
 * digest, deadline and revision. The Node changes a same-account model
 * from the Session's next turn, with no restart.
 */
const confirmSwitch = (
  dependencies: Wired,
  confirmation: SessionSwitchConfirmParameters,
): CliNodeEffect<Switched> =>
  confirmation.mode === "in-place"
    ? confirmInPlace(dependencies, confirmation)
    : Effect.gen(function* () {
        const switched = yield* dependencies.confirmSessionSwitch(confirmation);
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
    ["Mode", preview.mode],
    ["Executor", preview.target.executor],
    ["Connection", preview.target.connectionId],
    ["Model", preview.target.model],
    ["Goal", preview.goalCarried === true ? "carried" : undefined],
    ["Path", preview.path],
    ["Command", preview.commandId],
    ["Revision", preview.expectedRevision],
    ["Valid until", preview.validUntil],
  ]);

const switchedText = (switched: Switched): string =>
  fields([
    ["Session", switched.sessionId],
    [
      "Source",
      switched.sourceSessionId === switched.sessionId
        ? undefined
        : switched.sourceSessionId,
    ],
    ["Mode", switched.mode],
    ["Executor", switched.executor],
    ["Connection", switched.connectionId],
    ["Model", switched.model],
    ["Goal", switched.goalCarried === true ? "carried" : undefined],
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

/** What a switch runs on: a successor's dependencies and the switch, or the usage error that names the unavailable command. */
const wireSwitch = (context: SwitchContext): Wired => {
  const successor = wireSuccessor(context.dependencies, "Session switch");
  const { confirmSessionSwitch, previewSessionSwitch } = context.dependencies;
  if (confirmSessionSwitch === undefined || previewSessionSwitch === undefined)
    throw new CliArgumentError("Session switch is unavailable.");
  return { ...successor, confirmSessionSwitch, previewSessionSwitch };
};

/** Confirms a preview this run made, or one piped back, unless a bot proposed it. */
const confirmPreview = (
  dependencies: Wired,
  preview: object,
): Effect.Effect<
  CliNodeResult<Switched>,
  CliArgumentError,
  SecureRandom.SecureRandom
> =>
  refuseProposal(preview).pipe(
    Effect.flatMap((unproposed) =>
      confirmParameters(sessionSwitchConfirmParametersSchema, unproposed, [
        "goalCarried",
        "path",
        "proposal",
      ]),
    ),
    Effect.flatMap((confirmation) => confirmSwitch(dependencies, confirmation)),
  );

/**
 * `maia session switch <session-id> [--harness <id>] [--connection <id>]
 * [--model <id>] [--new-session]`: switches the Session in place by default
 * (a same-account model from its next turn, with no restart), or creates a
 * successor Session with `--new-session`.
 */
export const runSessionSwitch = (
  tokens: readonly string[],
  context: SwitchContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, SWITCH_OPTIONS);
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin")
    requirePipedAlone(parsed, "Session, target and command ID");
  const dependencies = wireSwitch(context);
  return runTwoPhase({
    confirm: (preview) => confirmPreview(dependencies, preview),
    context,
    mode,
    preview: () => previewSwitch(dependencies, parsed),
    prompt: {
      describe: previewText,
      question: "Switch this Session to the target binding?",
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};

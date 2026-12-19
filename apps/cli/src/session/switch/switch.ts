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
import type { SessionMarks } from "../marks/index.js";

type Preview = SessionSwitchPreviewResult;
type Confirmed = SessionSwitchConfirmResult;
type Target = SessionSwitchPreviewParameters["target"];
type SwitchOperations = Pick<
  SessionBranching,
  "confirmSessionSwitch" | "previewSessionSwitch"
> &
  Pick<SessionMarks, "setSessionSettings">;
type Wired = ReturnType<typeof wireSuccessor> & SwitchOperations;

/** What a switch needs of the CLI's context: a fork's, and the settings edit an in-place model change takes. */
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

const inPlaceValue = (
  r: Pick<Confirmed, "delivery" | "receipt" | "session"> & {
    readonly goalCarried?: boolean;
    readonly path?: "context-handoff";
    readonly sourceSessionId?: string;
  },
): Switched => ({
  ...bindingFields(r.session.executor),
  ...(r.session.worktree ? { branch: r.session.worktree.branch } : {}),
  delivery: r.delivery,
  ...(r.goalCarried ? { goalCarried: true } : {}),
  mode: "in-place",
  path: r.path ?? "context-handoff",
  receiptId: r.receipt.receiptId,
  sessionId: r.session.id,
  sourceSessionId: r.sourceSessionId ?? r.session.id,
});

const trySettingsEdit = (
  wired: Wired,
  input: SessionSwitchConfirmParameters,
): CliNodeEffect<Switched | undefined> => {
  if (input.target.executor || input.target.connectionId || !input.target.model)
    return Effect.succeed({ ok: true, value: undefined });
  return wired
    .setSessionSettings({
      commandId: input.commandId,
      expectedRevision: input.expectedRevision,
      model: input.target.model,
      sessionId: input.sessionId,
    })
    .pipe(
      Effect.map((set) => {
        if (set.ok) return { ok: true, value: inPlaceValue(set.value) };
        return set.error.code === "command_not_implemented"
          ? { ok: true, value: undefined }
          : set;
      }),
    );
};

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

const finishInPlace = (
  wired: Wired,
  switched: Confirmed,
): CliNodeEffect<Switched> =>
  Effect.gen(function* () {
    const { receipt, session } = switched;
    if (session.state === "failed")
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
  previewedHere: boolean,
): CliNodeEffect<Switched> =>
  Effect.gen(function* () {
    const edited = previewedHere
      ? yield* trySettingsEdit(wired, input)
      : { ok: true as const, value: undefined };
    if (!edited.ok || edited.value !== undefined)
      return edited as { readonly ok: true; readonly value: Switched };
    const switched = yield* wired.confirmSessionSwitch(input);
    return switched.ok ? yield* finishInPlace(wired, switched.value) : switched;
  });

/**
 * Switches in place or creates a successor with `--new-session`. A
 * same-account model edit of a preview this run made goes through
 * `session.settings.set`; a piped preview goes through
 * `session.switch.confirm`, which checks its proof, digest and expiry.
 */
const confirmSwitch = (
  dependencies: Wired,
  confirmation: SessionSwitchConfirmParameters,
  previewedHere: boolean,
): CliNodeEffect<Switched> =>
  confirmation.mode === "in-place"
    ? confirmInPlace(dependencies, confirmation, previewedHere)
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

/** What a switch runs on: a successor's dependencies, the switch and the settings edit, or the usage error that names the unavailable command. */
const wireSwitch = (context: SwitchContext): Wired => {
  const successor = wireSuccessor(context.dependencies, "Session switch");
  const { confirmSessionSwitch, previewSessionSwitch, setSessionSettings } =
    context.dependencies;
  if (
    confirmSessionSwitch === undefined ||
    previewSessionSwitch === undefined ||
    setSessionSettings === undefined
  )
    throw new CliArgumentError("Session switch is unavailable.");
  return {
    ...successor,
    confirmSessionSwitch,
    previewSessionSwitch,
    setSessionSettings,
  };
};

/** Confirms a preview this run made, or one piped back, unless a bot proposed it. */
const confirmPreview = (
  dependencies: Wired,
  preview: object,
  previewedHere: boolean,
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
    Effect.flatMap((confirmation) =>
      confirmSwitch(dependencies, confirmation, previewedHere),
    ),
  );

/**
 * `maia session switch <session-id> [--harness <id>] [--connection <id>]
 * [--model <id>] [--new-session]`: switches the Session in place by default
 * (routing a same-account model edit it previews through
 * `session.settings.set`), or creates a successor Session with
 * `--new-session`.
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
    confirm: (preview) =>
      confirmPreview(dependencies, preview, mode !== "confirm-stdin"),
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

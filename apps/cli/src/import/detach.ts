import {
  type LocalNodeCallResult,
  sessionDetachConfirmParametersSchema,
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
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import { type CliNodeCall, commandIdentifier } from "../local-node/index.js";

type Previewed = LocalNodeCallResult<"session.detach.preview">;
type Confirmed = LocalNodeCallResult<"session.detach.confirm">;

/** The part of the CLI's context the detach leaf reads: where it writes and the Node it addresses. */
export type DetachContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

const OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const callOf = (context: DetachContext): CliNodeCall => {
  const { call } = context.dependencies;
  if (call === undefined)
    throw new CliArgumentError("Session detach is unavailable.");
  return call;
};

const claimText = ({ executor, nativeId, writer }: Previewed["attachment"]) =>
  `${executor} ${nativeId} (${writer === "maia" ? "Maia writes" : "another driver writes"})`;

const previewText = (preview: Previewed): string =>
  fields([
    ["Session", preview.sessionId],
    ["Releases", claimText(preview.attachment)],
    ["Native session", "left as it is"],
    ["Command", preview.commandId],
    ["Valid until", preview.validUntil],
  ]);

const previewed: NodeResultPresenter<
  Previewed,
  { readonly command: "session.detach.preview"; readonly result: Previewed }
> = {
  toResult: (value) => ({ command: "session.detach.preview", result: value }),
  toText: ({ result }) => previewText(result),
};

const confirmed: NodeResultPresenter<
  Confirmed,
  { readonly command: "session.detach.confirm"; readonly result: Confirmed }
> = {
  toResult: (value) => ({ command: "session.detach.confirm", result: value }),
  toText: ({ result }) =>
    fields([
      ["Session", result.sessionId],
      ["Released", claimText(result.attachment)],
      ["Receipt", result.receipt.receiptId],
      ["Delivery", result.delivery],
    ]),
};

const readDetach = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  const [sessionId = ""] = parsed.positionals;
  return Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({ commandId, sessionId }),
  );
};

/** The two-phase mode; a piped preview carries everything, so it takes no other input. */
const readMode = (parsed: ParsedOptions, context: DetachContext) => {
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (
    mode === "confirm-stdin" &&
    (parsed.positionals.length > 0 || parsed.options.size > 0)
  )
    throw new CliArgumentError(
      "A piped preview carries its Session and command ID: give '--confirm-stdin' alone.",
    );
  return mode;
};

/**
 * `maia session detach <session-id>`: the Node previews the claim it would
 * release, then a person confirms. Maia stops claiming the native session
 * and writes nothing to it; the Session stays as a record and never resumes
 * it.
 */
export const runSessionDetach = (
  tokens: readonly string[],
  context: DetachContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, OPTIONS);
  const mode = readMode(parsed, context);
  const call = callOf(context);
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(sessionDetachConfirmParametersSchema, preview, [
          "attachment",
        ]),
        (confirmation) => call("session.detach.confirm", confirmation),
      ),
    context,
    mode,
    preview: () =>
      Effect.flatMap(readDetach(parsed), (detach) =>
        call("session.detach.preview", detach),
      ),
    prompt: {
      describe: previewText,
      question: "Release this Session's claim on its native session?",
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};

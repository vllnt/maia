import {
  type LocalNodeCallResult,
  sessionSetupConfirmParametersSchema,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  fields,
  type NodeResultPresenter,
  type OutputContext,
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
  type CliNodeCall,
  type CliNodeEffect,
  commandIdentifier,
} from "../../local-node/index.js";
import { requirePipedAlone } from "../fork/index.js";

/** What `session setup apply` asks of the Node: the typed call. */
export type SetupContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

type Preview = LocalNodeCallResult<"session.setup.preview">;
type Confirmed = LocalNodeCallResult<"session.setup.confirm">;

const SETUP_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const previewSetup = (
  call: CliNodeCall,
  { options, positionals }: ParsedOptions,
): CliNodeEffect<Preview> => {
  requirePositionals(positionals, 1);
  return Effect.flatMap(
    commandIdentifier(options.get("--command-id")),
    (commandId) =>
      call("session.setup.preview", {
        commandId,
        sessionId: positionals[0] ?? "",
      }),
  );
};

type Script = Preview["setup"];

/** One script's rows: its command, then each file it names with its digest. */
const scriptRows = (label: string, script: Script) => [
  [label, script.command.join(" ")] as const,
  ...script.files.map((file) => [`File ${file.path}`, file.sha256] as const),
];

/** What a person reads before confirming: each command, the files it names and their digests. The proof stays out of human text and in `--json`, for the confirmation. */
const previewText = ({ dev, setup, teardown, ...preview }: Preview): string =>
  fields([
    ["Session", preview.sessionId],
    ...scriptRows("Command", setup),
    ...(teardown === undefined ? [] : scriptRows("Teardown", teardown)),
    ...(dev === undefined ? [] : scriptRows("Dev", dev)),
    ["Confirmed", preview.approved ? "yes" : "no"],
    ["Digest", preview.setupDigest],
    ["Command ID", preview.commandId],
    ["Revision", preview.expectedRevision],
    ["Valid until", preview.validUntil],
  ]);

const confirmedText = (confirmed: Confirmed): string =>
  fields([
    ["Session", confirmed.sessionId],
    ["Digest", confirmed.setupDigest],
    ["Delivery", confirmed.delivery],
    ["Receipt", confirmed.receipt.receiptId],
  ]);

const previewed: NodeResultPresenter<
  Preview,
  { readonly command: "session.setup.preview"; readonly result: Preview }
> = {
  toResult: (value) => ({ command: "session.setup.preview", result: value }),
  toText: ({ result }) => previewText(result),
};

const confirmed: NodeResultPresenter<
  Confirmed,
  { readonly command: "session.setup.confirm"; readonly result: Confirmed }
> = {
  toResult: (value) => ({ command: "session.setup.confirm", result: value }),
  toText: ({ result }) => confirmedText(result),
};

const confirmSetup = (call: CliNodeCall, preview: object) =>
  Effect.flatMap(
    confirmParameters(sessionSetupConfirmParametersSchema, preview, [
      "approved",
      "dev",
      "setup",
      "teardown",
    ]),
    (confirmation) => call("session.setup.confirm", confirmation),
  );

/**
 * `maia session setup apply <session-id> [--command-id <id>]`: a preview of the
 * Project's setup script for the Session's worktree, then a confirmation that
 * lets that script run. A new or changed script waits for it.
 */
export const runSessionSetupApply = (
  tokens: readonly string[],
  context: SetupContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, SETUP_OPTIONS);
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin")
    requirePipedAlone(parsed, "Session, script digest and command ID");
  const { call } = context.dependencies;
  if (call === undefined)
    throw new CliArgumentError("Session setup is unavailable.");
  return runTwoPhase({
    confirm: (preview) => confirmSetup(call, preview),
    context,
    mode,
    preview: () => previewSetup(call, parsed),
    prompt: {
      describe: previewText,
      question:
        "Let this setup script run in the Project's Session worktrees? A changed script asks again.",
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};

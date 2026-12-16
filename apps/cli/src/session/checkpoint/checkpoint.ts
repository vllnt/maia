import {
  type LocalNodeCallResult,
  sessionCheckpointRewindConfirmParametersSchema,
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

/** What `session checkpoint` asks of the Node: the typed call. */
export type CheckpointContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

type Listed = LocalNodeCallResult<"session.checkpoint.list">;
type Preview = LocalNodeCallResult<"session.checkpoint.rewind.preview">;
type Rewound = LocalNodeCallResult<"session.checkpoint.rewind.confirm">;

const callOf = (context: CheckpointContext): CliNodeCall => {
  const { call } = context.dependencies;
  if (call === undefined)
    throw new CliArgumentError("Session checkpoints are unavailable.");
  return call;
};

const sessionOf = (parsed: ParsedOptions): string => {
  const sessionId = parsed.options.get("--session");
  if (sessionId === undefined)
    throw new CliArgumentError("Option '--session' is required.");
  return sessionId;
};

const listText = ({ checkpoints, sessionId }: Listed): string =>
  checkpoints.length === 0
    ? `Session ${sessionId} has no checkpoint yet; one is kept after each turn.\n`
    : checkpoints
        .map(
          (checkpoint) =>
            `${checkpoint.id}\t${checkpoint.kind}\t${checkpoint.createdAt}\t${checkpoint.turnId ?? "-"}\n`,
        )
        .join("");

const listed: NodeResultPresenter<
  Listed,
  { readonly command: "session.checkpoint.list"; readonly result: Listed }
> = {
  toResult: (value) => ({ command: "session.checkpoint.list", result: value }),
  toText: ({ result }) => listText(result),
};

/**
 * `maia session checkpoint list --session <session-id>`: a coding Session's
 * file checkpoints, oldest first.
 */
export const runSessionCheckpointList = (
  tokens: readonly string[],
  context: CheckpointContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, {
    allowed: new Set(["--session"]),
    allowedFlags: new Set(),
    repeatable: new Set(),
  });
  requirePositionals(parsed.positionals, 0);
  return callOf(context)("session.checkpoint.list", {
    sessionId: sessionOf(parsed),
  }).pipe(Effect.map((result) => writeNodeResult(result, context, listed)));
};

const REWIND_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--session"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const previewRewind = (
  call: CliNodeCall,
  parsed: ParsedOptions,
): CliNodeEffect<Preview> => {
  requirePositionals(parsed.positionals, 1);
  const [checkpointId = ""] = parsed.positionals;
  const sessionId = sessionOf(parsed);
  return Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      call("session.checkpoint.rewind.preview", {
        checkpointId,
        commandId,
        sessionId,
      }),
  );
};

/** What a person reads before confirming: each file the rewind changes and the work it keeps aside. The proof stays in `--json`, for the confirmation. */
const previewText = (preview: Preview): string =>
  fields([
    ["Session", preview.sessionId],
    ["Checkpoint", preview.checkpointId],
    ...preview.changes.map(
      ({ change, path }) => [`File ${path}`, change] as const,
    ),
    ["Files", String(preview.totalChanges)],
    ...preview.unsaved.map((path) => ["Uncommitted", path] as const),
    ["Command ID", preview.commandId],
    ["Revision", preview.expectedRevision],
    ["Valid until", preview.validUntil],
  ]);

const rewoundText = (rewound: Rewound): string =>
  fields([
    ["Session", rewound.sessionId],
    ["Checkpoint", rewound.checkpointId],
    ["Kept as", rewound.kept],
    ["Delivery", rewound.delivery],
    ["Receipt", rewound.receipt.receiptId],
  ]);

const previewed: NodeResultPresenter<
  Preview,
  {
    readonly command: "session.checkpoint.rewind.preview";
    readonly result: Preview;
  }
> = {
  toResult: (value) => ({
    command: "session.checkpoint.rewind.preview",
    result: value,
  }),
  toText: ({ result }) => previewText(result),
};

const rewound: NodeResultPresenter<
  Rewound,
  {
    readonly command: "session.checkpoint.rewind.confirm";
    readonly result: Rewound;
  }
> = {
  toResult: (value) => ({
    command: "session.checkpoint.rewind.confirm",
    result: value,
  }),
  toText: ({ result }) => rewoundText(result),
};

const confirmRewind = (call: CliNodeCall, preview: object) =>
  Effect.flatMap(
    confirmParameters(sessionCheckpointRewindConfirmParametersSchema, preview, [
      "changes",
      "totalChanges",
      "unsaved",
    ]),
    (confirmation) => call("session.checkpoint.rewind.confirm", confirmation),
  );

/**
 * `maia session checkpoint restore <checkpoint-id> --session <session-id>`: a preview of
 * the files a rewind changes, then a confirmation that rewrites them. The
 * Node keeps the replaced files in a new checkpoint, so a rewind back to it
 * undoes this one.
 */
export const runSessionCheckpointRestore = (
  tokens: readonly string[],
  context: CheckpointContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, REWIND_OPTIONS);
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin")
    requirePipedAlone(parsed, "Session, checkpoint and command ID");
  const call = callOf(context);
  return runTwoPhase({
    confirm: (preview) => confirmRewind(call, preview),
    context,
    mode,
    preview: () => previewRewind(call, parsed),
    prompt: {
      describe: previewText,
      question:
        "Rewind the Session's files to this checkpoint? The Node keeps the current files as a new checkpoint first.",
    },
    writeConfirm: (result) => writeNodeResult(result, context, rewound),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};

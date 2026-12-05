import {
  type LocalNodeCallResult,
  sessionCommandConfirmParametersSchema,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import {
  cell,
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
  readOptionalRevision,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../../command-line/two-phase/index.js";
import {
  changeAtRevision,
  type CliNodeCall,
  type CliNodeEffect,
  commandIdentifier,
} from "../../local-node/index.js";
import { requirePipedAlone } from "../fork/index.js";

/** What `session command` needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: {
    readonly call?: CliNodeCall;
    readonly showSession?: ShowSession;
  };
};

/** The read of a Session, of which `send` needs the revision alone. */
type ShowSession = (
  sessionId: string,
) => CliNodeEffect<{ readonly session: { readonly revision: string } }>;

type Listed = LocalNodeCallResult<"session.command.list">;
type Preview = LocalNodeCallResult<"session.command.preview">;
type Confirmed = LocalNodeCallResult<"session.command.confirm">;

const UNAVAILABLE = "Session commands are unavailable.";

const wired = (context: CommandContext): CliNodeCall => {
  const { call } = context.dependencies;
  if (call === undefined) throw new CliArgumentError(UNAVAILABLE);
  return call;
};

/** The cells after a command's name and class: what a refused one changes and the operation to use, a custom one's description. */
const detailOf = (command: Listed["commands"][number]): string => {
  switch (command.class) {
    case "custom":
      return `\t${cell(command.description ?? "-")}`;
    case "mutating":
    case "read-only":
      return "";
    case "refused":
      return `\t${command.reason}\t${command.operation ?? "-"}`;
  }
};

/** One row per command: its name, class and details; a Project's own commands come last, as the Node lists them. */
const listText = ({ commands, executor, harnessVersion }: Listed): string => {
  const heading = `${cell(executor)} ${cell(harnessVersion ?? "(no harness version)")}\n`;
  const rows = commands.map(
    (command) => `/${command.name}\t${command.class}${detailOf(command)}\n`,
  );
  return heading + (rows.length === 0 ? "no commands\n" : rows.join(""));
};

const previewText = (preview: Preview): string =>
  fields([
    ["Session", preview.sessionId],
    ["Command", `/${preview.command}`],
    ["Arguments", preview.arguments],
    ["Class", preview.class],
    ["Command ID", preview.commandId],
    ["Revision", preview.expectedRevision],
    ["Valid until", preview.validUntil],
  ]);

const confirmedText = ({ class: kind, delivery, receipt, turn }: Confirmed) =>
  fields([
    ["Session", turn.sessionId],
    ["Turn", turn.id],
    ["Class", kind],
    ["Delivery", delivery],
    ["Receipt", receipt.receiptId],
  ]);

const listed: NodeResultPresenter<
  Listed,
  { readonly command: "session.command.list"; readonly result: Listed }
> = {
  toResult: (value) => ({ command: "session.command.list", result: value }),
  toText: ({ result }) => listText(result),
};

const previewed: NodeResultPresenter<
  Preview,
  { readonly command: "session.command.preview"; readonly result: Preview }
> = {
  toResult: (value) => ({ command: "session.command.preview", result: value }),
  toText: ({ result }) => previewText(result),
};

const confirmed: NodeResultPresenter<
  Confirmed,
  { readonly command: "session.command.confirm"; readonly result: Confirmed }
> = {
  toResult: (value) => ({ command: "session.command.confirm", result: value }),
  toText: ({ result }) => confirmedText(result),
};

/** `maia session command list --session <session-id>`: the native commands the Session's executor declares at its harness version. */
export const runSessionCommandList = (
  tokens: readonly string[],
  context: CommandContext,
): Effect.Effect<number, never, Crypto.Crypto> => {
  const parsed = parseOptionsWith(tokens, {
    allowed: new Set(["--session"]),
    allowedFlags: new Set(),
    repeatable: new Set(),
  });
  requirePositionals(parsed.positionals, 0);
  const sessionId = parsed.options.get("--session");
  if (sessionId === undefined)
    throw new CliArgumentError("Option '--session' is required.");
  return Effect.map(
    wired(context)("session.command.list", { sessionId }),
    (result) => writeNodeResult(result, context, listed),
  );
};

/**
 * The Node's preview of the command the arguments name, without its slash, at
 * the revision the person named or else the Session's current one, read
 * before the preview so the person confirms what the Node compared.
 */
const previewCommand = (
  context: CommandContext,
  { options, positionals }: ParsedOptions,
): CliNodeEffect<Preview> => {
  requirePositionals(positionals, 2);
  const [sessionId = "", command = ""] = positionals;
  const named = readOptionalRevision(options);
  const arguments_ = options.get("--arguments");
  const call = wired(context);
  const { showSession } = context.dependencies;
  if (showSession === undefined) throw new CliArgumentError(UNAVAILABLE);
  return Effect.flatMap(
    commandIdentifier(options.get("--command-id")),
    (commandId) =>
      changeAtRevision(named, {
        change: (expectedRevision) =>
          call("session.command.preview", {
            ...(arguments_ === undefined ? {} : { arguments: arguments_ }),
            command: command.replace(/^\//u, ""),
            commandId,
            expectedRevision,
            sessionId,
          }),
        read: () => showSession(sessionId),
        revisionOf: ({ session }) => ({ ok: true, value: session.revision }),
      }),
  );
};

const SEND_OPTIONS: OptionSpec = {
  allowed: new Set(["--arguments", "--command-id", "--expected-revision"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

/**
 * `maia session command send <session-id> <command>`: the Node previews a
 * command the Session's executor declares, then a person confirms and it goes
 * to the executor as the Session's next turn. An undeclared or refused command
 * fails naming it. Without `--expected-revision` it reads the Session's
 * revision before the preview.
 */
export const runSessionCommandSend = (
  tokens: readonly string[],
  context: CommandContext,
): Effect.Effect<number, CliArgumentError, Crypto.Crypto> => {
  const parsed = parseOptionsWith(tokens, SEND_OPTIONS);
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin")
    requirePipedAlone(parsed, "Session, command and command ID");
  const call = wired(context);
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(sessionCommandConfirmParametersSchema, preview, [
          "class",
        ]),
        (confirmation) => call("session.command.confirm", confirmation),
      ),
    context,
    mode,
    preview: () => previewCommand(context, parsed),
    prompt: {
      describe: previewText,
      question: "Send this command to the Session's executor?",
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};

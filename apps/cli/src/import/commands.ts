import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  reportError,
} from "../command-line/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import {
  ADOPT_CONFIRM_USAGE,
  APPLY_USAGE,
  readAdopt,
  readHistory,
  readPreviewId,
  readScan,
  readT3,
} from "./input.js";
import {
  formatAdoptConfirm,
  formatAdoptPreview,
  formatHistory,
  formatScan,
  formatT3Confirm,
  formatT3Preview,
} from "./output.js";

type Dependencies = CommandContext["dependencies"];

const missingClient = () =>
  Effect.fail(new CliArgumentError("Session discovery is unavailable."));

/** The same `{ ok, result: { command, result } }` envelope as every command. */
const write = <TValue>(
  response: CliNodeResult<TValue>,
  context: CommandContext,
  output: {
    readonly command: string;
    readonly format: (value: TValue) => string;
  },
): number => {
  if (!response.ok) return reportError(response.error, context);
  context.io.stdout(
    context.json
      ? `${JSON.stringify({ ok: true, result: { command: output.command, result: response.value } })}\n`
      : output.format(response.value),
  );
  return 0;
};

const required = <TName extends keyof Dependencies>(
  context: CommandContext,
  name: TName,
): Effect.Effect<NonNullable<Dependencies[TName]>, CliArgumentError> => {
  const operation = context.dependencies[name];
  return operation === undefined ? missingClient() : Effect.succeed(operation);
};

const runScan = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const input = readScan(tokens);
    const list = yield* required(context, "listDiscoveredSessions");
    return write(yield* list(input), context, {
      command: "discovery.sessions.list",
      format: formatScan,
    });
  });

const runT3 = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const input = readT3(tokens);
    const preview = yield* required(context, "previewT3Import");
    return write(yield* preview(input), context, {
      command: "import.t3.preview",
      format: formatT3Preview,
    });
  });

const runApply = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const previewId = readPreviewId(tokens, APPLY_USAGE, "t3import_");
    const confirm = yield* required(context, "confirmT3Import");
    return write(yield* confirm(previewId), context, {
      command: "import.t3.confirm",
      format: formatT3Confirm,
    });
  });

const failed = (context: CommandContext) => (error: unknown) =>
  Effect.sync(() =>
    reportError(
      {
        code:
          error instanceof CliArgumentError
            ? "invalid_argument"
            : "internal_error",
        message:
          error instanceof CliArgumentError
            ? error.message
            : "The discovery command failed.",
        retryable: false,
      },
      context,
    ),
  );

/** `maia import scan`, `maia import t3` and `maia import apply <preview-id>`. */
export const runImportCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [action, ...rest] = tokens;
  const program = Effect.suspend(() => {
    if (action === "scan") return runScan(rest, context);
    if (action === "t3") return runT3(rest, context);
    if (action === "apply") return runApply(rest, context);
    return Effect.fail(
      new CliArgumentError("Usage: maia import <scan|t3|apply>"),
    );
  });
  return program.pipe(Effect.catch(failed(context)));
};

const runHistory = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const input = readHistory(tokens);
    const read = yield* required(context, "readSessionHistory");
    return write(yield* read(input), context, {
      command: "session.history.read",
      format: formatHistory,
    });
  });

const runAdoptConfirm = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const previewId = readPreviewId(tokens, ADOPT_CONFIRM_USAGE, "adopt_");
    const confirm = yield* required(context, "confirmSessionAdopt");
    return write(yield* confirm(previewId), context, {
      command: "session.adopt.confirm",
      format: formatAdoptConfirm,
    });
  });

const runAdopt = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const input = readAdopt(tokens);
    const preview = yield* required(context, "previewSessionAdopt");
    return write(yield* preview(input), context, {
      command: "session.adopt.preview",
      format: formatAdoptPreview,
    });
  });

const sessionCommand = (subcommand: SessionDiscoverySubcommand) => {
  if (subcommand === "adopt") return runAdopt;
  return subcommand === "history" ? runHistory : runAdoptConfirm;
};

export type SessionDiscoverySubcommand = "adopt" | "adopt-confirm" | "history";

/** `maia session history|adopt|adopt-confirm`, loaded on first use. */
export const runSessionDiscoveryCommand = (
  subcommand: SessionDiscoverySubcommand,
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() => sessionCommand(subcommand)(tokens, context)).pipe(
    Effect.catch(failed(context)),
  );

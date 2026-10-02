import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  reportError,
} from "../command-line/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import {
  readAdopt,
  readApply,
  readHistory,
  readScan,
  SCAN_USAGE,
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

/** T3 rides along a scan's first page as an import preview to apply. */
const runScan = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const input = readScan(tokens);
    const list = yield* required(context, "listDiscoveredSessions");
    const sessions = yield* list(input);
    if (!sessions.ok) return reportError(sessions.error, context);
    const t3 =
      input.sources.includes("t3") && input.cursor === undefined
        ? yield* (yield* required(context, "previewT3Import"))({})
        : undefined;
    const t3Preview = t3?.ok === true ? t3.value : undefined;
    context.io.stdout(
      context.json
        ? `${JSON.stringify({ ok: true, result: { command: "import.scan", result: { sessions: sessions.value, ...(t3Preview === undefined ? {} : { t3Import: t3Preview }), ...(t3?.ok === false ? { t3ImportError: t3.error } : {}) } } })}\n`
        : `${formatScan(sessions.value)}${t3Preview === undefined ? "" : formatT3Preview(t3Preview)}`,
    );
    return 0;
  });

const runApply = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const { kind, previewId } = readApply(tokens);
    if (kind === "adopt")
      return write(
        yield* (yield* required(context, "confirmSessionAdopt"))(previewId),
        context,
        { command: "session.adopt.confirm", format: formatAdoptConfirm },
      );
    return write(
      yield* (yield* required(context, "confirmT3Import"))(previewId),
      context,
      { command: "import.t3.confirm", format: formatT3Confirm },
    );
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

/** `maia import scan` and `maia import apply <preview-id>`. */
export const runImportCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [action, ...rest] = tokens;
  const program = Effect.suspend(() => {
    if (action === "scan") return runScan(rest, context);
    if (action === "apply") return runApply(rest, context);
    return Effect.fail(
      new CliArgumentError(
        `Usage: ${SCAN_USAGE} | maia import apply <preview-id>`,
      ),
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

const runAdopt = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const input = readAdopt(tokens);
    const preview = yield* required(context, "previewSessionAdopt");
    return write(yield* preview(input), context, {
      command: "session.adopt.preview",
      format: formatAdoptPreview,
    });
  });

/** `maia session history` and `maia session adopt`, loaded on first use. */
export const runSessionDiscoveryCommand = (
  subcommand: "adopt" | "history",
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() =>
    subcommand === "history"
      ? runHistory(tokens, context)
      : runAdopt(tokens, context),
  ).pipe(Effect.catch(failed(context)));

import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  jsonLine,
  parseOptions,
  readTwoPhaseMode,
  reportError,
  requirePositionals,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import { readAdopt, readHistory, readScan } from "./input.js";
import {
  formatAdoptConfirm,
  formatAdoptPreview,
  formatHistory,
  formatScan,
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
      ? jsonLine({
          ok: true,
          result: { command: output.command, result: response.value },
        })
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

/** `maia import scan`. */
export const runScan = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readScan(tokens);
    const list = yield* required(context, "listDiscoveredSessions");
    return write(yield* list(input), context, {
      command: "discovery.sessions.list",
      format: formatScan,
    });
  }).pipe(Effect.catch(failed(context)));

/** `maia session history read <session-id|claude:<id>|codex:<id>>`. */
export const runHistoryRead = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readHistory(tokens);
    const read = yield* required(context, "readSessionHistory");
    return write(yield* read(input), context, {
      command: "session.history.read",
      format: formatHistory,
    });
  }).pipe(Effect.catch(failed(context)));

const previewIdOf = (preview: object): string => {
  const previewId: unknown = Reflect.get(preview, "previewId");
  if (typeof previewId !== "string" || !previewId.startsWith("adopt_"))
    throw new CliArgumentError(
      "The piped preview is invalid; pipe the output of 'maia --json session adopt … --dry-run'.",
    );
  return previewId;
};

/** The adopt leaf's options and how it confirms; a piped confirmation takes no session. */
const readAdoptMode = (tokens: readonly string[], context: CommandContext) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--workspace"]),
    new Set(["--attest-ended", ...TWO_PHASE_FLAGS]),
  );
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin") requirePositionals(parsed.positionals, 0);
  return { mode, parsed };
};

/**
 * `maia session adopt`: the Node previews the adoption, then a person
 * confirms at the terminal, or `--confirm-stdin` confirms a piped preview.
 */
export const runAdopt = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { mode, parsed } = readAdoptMode(tokens, context);
    const previewSessionAdopt = yield* required(context, "previewSessionAdopt");
    const confirmSessionAdopt = yield* required(context, "confirmSessionAdopt");
    return yield* runTwoPhase({
      confirm: (preview) =>
        Effect.suspend(() => confirmSessionAdopt(previewIdOf(preview))),
      context,
      mode,
      preview: () =>
        Effect.suspend(() => previewSessionAdopt(readAdopt(parsed))),
      prompt: { describe: formatAdoptPreview, question: "Adopt this session?" },
      writeConfirm: (result) =>
        write(result, context, {
          command: "session.adopt.confirm",
          format: formatAdoptConfirm,
        }),
      writePreview: (result) =>
        write(result, context, {
          command: "session.adopt.preview",
          format: formatAdoptPreview,
        }),
    });
  }).pipe(Effect.catch(failed(context)));

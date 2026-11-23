import {
  DEFAULT_ROUTINE_TRIGGER_RATE_PER_MINUTE,
  type RoutineTriggerFilter,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { OutputContext } from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptions,
  readExpectedRevision,
  recoverStdin,
  requirePositionals,
} from "../../command-line/input/index.js";
import { TWO_PHASE_FLAGS } from "../../command-line/two-phase/index.js";
import { commandIdentifier } from "../../local-node/index.js";

/** The options of `trigger add`; `--filter` repeats, and the secret never rides an option. */
export const TRIGGER_ADD_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--filter", "--rate-per-minute"]),
  allowedFlags: new Set([...TWO_PHASE_FLAGS, "--secret-stdin"]),
  repeatable: new Set(["--filter"]),
};

const readRate = (value: string | undefined): number => {
  if (value === undefined) return DEFAULT_ROUTINE_TRIGGER_RATE_PER_MINUTE;
  if (!/^(?:[1-9]|[1-5]\d|60)$/u.test(value))
    throw new CliArgumentError(
      "Option '--rate-per-minute' must be an integer from 1 to 60.",
    );
  return Number(value);
};

/**
 * What a filter compares to: `true` or `false` is a boolean, an integer is a
 * number, text in double quotes is that text (so `"42"` stays a string), and
 * anything else is text as typed.
 */
const readEquals = (text: string): RoutineTriggerFilter["equals"] => {
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^(?:0|-?[1-9]\d{0,14})$/u.test(text)) return Number(text);
  return text.length >= 2 && text.startsWith('"') && text.endsWith('"')
    ? text.slice(1, -1)
    : text;
};

const readFilter = (text: string): RoutineTriggerFilter => {
  const separator = text.indexOf("=");
  if (separator < 1)
    throw new CliArgumentError("Option '--filter' takes path=value.");
  return {
    equals: readEquals(text.slice(separator + 1)),
    path: text.slice(0, separator),
  };
};

/**
 * Every `--filter path=value`, read from the tokens themselves: the option
 * parser joins repeats with commas, which a value may contain.
 */
const readFilters = (
  tokens: readonly string[],
): readonly RoutineTriggerFilter[] =>
  tokens.flatMap((token, index) => {
    if (tokens[index - 1] === "--filter") return [readFilter(token)];
    return token.startsWith("--filter=")
      ? [readFilter(token.slice("--filter=".length))]
      : [];
  });

/** The preview's input: the routine, its filters and rate, and a command ID. */
export const readTriggerAdd = (
  parsed: ParsedOptions,
  tokens: readonly string[],
) => {
  requirePositionals(parsed.positionals, 1);
  const filters = readFilters(tokens);
  const ratePerMinute = readRate(parsed.options.get("--rate-per-minute"));
  return Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({
      commandId,
      filters,
      ratePerMinute,
      routineId: parsed.positionals[0] ?? "",
    }),
  );
};

export const readTriggerList = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--routine"]));
  requirePositionals(parsed.positionals, 0);
  const routineId = parsed.options.get("--routine");
  if (routineId === undefined)
    throw new CliArgumentError("Option '--routine' is required.");
  return { routineId };
};

export const readTriggerDisable = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision"]),
  );
  requirePositionals(parsed.positionals, 1);
  const expectedRevision = readExpectedRevision(
    parsed.options.get("--expected-revision"),
  );
  return Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({
      commandId,
      expectedRevision,
      triggerId: parsed.positionals[0] ?? "",
    }),
  );
};

const NO_SECRET =
  "Standard input holds no signing secret: pipe one line of 32 to 256 printable ASCII characters to '--secret-stdin'.";

/**
 * The signing secret from standard input, without one trailing newline. Its
 * rules are the Node's: the confirmation checks them, and no message here or
 * there repeats the value.
 */
export const readSecret = (context: Pick<OutputContext, "io">) => {
  const stdin = context.io.stdin;
  if (stdin === undefined)
    return Effect.fail(new CliArgumentError("Standard input is unavailable."));
  return recoverStdin(
    stdin({ label: "signing secret", maxBytes: 1024, maxChunks: 8 }),
    () =>
      new CliArgumentError(
        "Maia could not read the signing secret from standard input.",
      ),
  ).pipe(
    Effect.map((text) => text.replace(/\r?\n$/u, "")),
    Effect.filterOrFail(
      (secret) => secret !== "",
      () => new CliArgumentError(NO_SECRET),
    ),
  );
};

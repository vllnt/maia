import {
  CliArgumentError,
  type ParsedOptions,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  TWO_PHASE_FLAGS,
  type TwoPhaseMode,
} from "../command-line/two-phase/index.js";

export const VALUE_STDIN = "--value-stdin";

/** What `maia secret set` takes besides its confirmation flags: an option never carries the value. */
export const SET_OPTIONS: ReadonlySet<string> = new Set([
  "--command-id",
  "--header",
  "--origin",
]);

/** The confirmation flags and `--value-stdin`, the one way a script hands over the value. */
export const SET_FLAGS: ReadonlySet<string> = new Set([
  ...TWO_PHASE_FLAGS,
  VALUE_STDIN,
]);

/**
 * The secret a person sets, its command, where its value comes from, and the
 * one https origin and header the Node may send it to; a secret set without
 * an origin goes nowhere.
 */
export const readSecretSet = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  const [name = ""] = parsed.positionals;
  const header = parsed.options.get("--header");
  const origin = parsed.options.get("--origin");
  return {
    binding: {
      ...(header === undefined ? {} : { header }),
      ...(origin === undefined ? {} : { origin }),
    },
    commandId: parsed.options.get("--command-id"),
    name,
    valueFromStdin: parsed.flags.has(VALUE_STDIN),
  };
};

/**
 * Standard input carries the value when `--yes` confirms at once. A preview
 * sends no value, a prompt asks at the terminal that reads standard input, and
 * a piped confirmation reads the value from the piped preview.
 */
export const requireValueChannel = (
  mode: Exclude<TwoPhaseMode, "confirm-stdin">,
  valueFromStdin: boolean,
): void => {
  if (valueFromStdin && mode !== "yes")
    throw new CliArgumentError(
      `Option '${VALUE_STDIN}' goes with '--yes': a preview sends no value, and a terminal prompt reads the value at the terminal.`,
    );
};

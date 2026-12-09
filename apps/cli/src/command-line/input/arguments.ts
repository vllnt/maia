import { Buffer } from "node:buffer";

import type { ProtocolError } from "@maiaos/sdk";
import * as Data from "effect/Data";

const MAX_ARGUMENT_BYTES = 16 * 1024;
const MAX_ARGUMENT_COUNT = 32;
const MAX_TOKEN_BYTES = 4096;
const MAX_SIGNED_INT_64 = 9_223_372_036_854_775_807n;
/** The protocol's default page size. */
const DEFAULT_PAGE_SIZE = 20;

export type ParsedArguments = {
  /** `-h` or `--help` appeared before `--`. */
  readonly help: boolean;
  readonly json: boolean;
  readonly jsonFlagCount: number;
  /** The registered remote Node that `--node` addresses, if any. */
  readonly node?: string;
  /** `--no-input`: never prompt, as without a terminal. */
  readonly noInput: boolean;
  readonly profile?: string;
  readonly tokens: readonly string[];
};

export type ParsedOptions = {
  readonly flags: ReadonlySet<string>;
  readonly options: ReadonlyMap<string, string>;
  readonly positionals: readonly string[];
};

/** Invalid command input: usage, exit 64. Pure parsers throw it; Effect code fails with it. */
export class CliArgumentError extends Data.TaggedError("CliArgumentError")<{
  readonly message: string;
}> {
  public constructor(message: string) {
    super({ message });
  }
}

/** A refusal the CLI decides before any request, such as a missing person: its error, no usage. */
export class CliRefusalError extends Data.TaggedError("CliRefusalError")<{
  readonly error: ProtocolError;
}> {}

/**
 * The first limit a command line breaks, named with its number, and how to
 * pass long text instead; none when the line is within bounds. The check runs
 * before the CLI reads the command, so the advice names the options that carry text
 * and leaves the command's own `--help` to say which it has. The message
 * never repeats an argument.
 */
export const argumentLimitBreach = (
  arguments_: readonly string[],
): undefined | { readonly hint: string; readonly message: string } => {
  const hint =
    "Pass long text on standard input or from a file with --prompt-stdin, --from-file or --input-stdin, where the command has one. Run 'maia <command> --help' to see which.";
  if (arguments_.length > MAX_ARGUMENT_COUNT)
    return {
      hint,
      message: `Too many arguments: ${String(arguments_.length)} given, the limit is ${String(MAX_ARGUMENT_COUNT)}.`,
    };
  const sized = arguments_.map((argument, index) => ({
    bytes: Buffer.byteLength(argument, "utf8"),
    position: index + 1,
  }));
  const oversized = sized.find(({ bytes }) => bytes > MAX_TOKEN_BYTES);
  if (oversized !== undefined)
    return {
      hint,
      message: `Argument ${String(oversized.position)} is too long: ${String(oversized.bytes)} bytes, the limit for one argument is ${String(MAX_TOKEN_BYTES)} bytes.`,
    };
  const total = sized.reduce((sum, { bytes }) => sum + bytes, 0);
  return total > MAX_ARGUMENT_BYTES
    ? {
        hint,
        message: `The arguments are too long together: ${String(total)} bytes, the limit is ${String(MAX_ARGUMENT_BYTES)} bytes (${String(MAX_ARGUMENT_BYTES / 1024)} KiB).`,
      }
    : undefined;
};

/** The name `--node` and every Node label give this machine's own Node. */
export const LOCAL_NODE = "local";

const PROFILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const NODE_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/u;
type ValueOption = "--node" | "--profile";
type GlobalFlag = "--help" | "--json" | "--no-input" | "-h";

const GLOBAL_FLAGS: ReadonlySet<string> = new Set<GlobalFlag>([
  "--help",
  "--json",
  "--no-input",
  "-h",
]);

/** A `--profile` or `--node` value names a profile or a registered Node. */
export const readGlobalValue = (
  option: ValueOption,
  value: string | undefined,
): string => {
  if (value === undefined || value.startsWith("-"))
    throw new CliArgumentError(`Option '${option}' requires a value.`);
  if (!(option === "--node" ? NODE_PATTERN : PROFILE_PATTERN).test(value))
    throw new CliArgumentError(`Option '${option}' is invalid.`);
  return value;
};

/** A Node named as an argument, spelled as `--node` takes it. */
export const readNodeName = (value: string): string => {
  if (!NODE_PATTERN.test(value))
    throw new CliArgumentError(
      "A Node name is lowercase letters, digits and hyphens, at most 63 characters.",
    );
  return value;
};

type GlobalScan = {
  readonly flags: Map<string, number>;
  readonly tokens: string[];
  readonly values: Map<ValueOption, string>;
};

const scanToken = (
  scan: GlobalScan,
  tokens: readonly string[],
  index: number,
): number => {
  const token = tokens[index] ?? "";
  if (GLOBAL_FLAGS.has(token)) {
    scan.flags.set(token, (scan.flags.get(token) ?? 0) + 1);
    return 1;
  }
  if (token === "--node" || token === "--profile") {
    if (scan.values.has(token))
      throw new CliArgumentError(`Option '${token}' may be used only once.`);
    scan.values.set(token, readGlobalValue(token, tokens[index + 1]));
    return 2;
  }
  scan.tokens.push(token);
  return 1;
};

const scanFrom = (
  scan: GlobalScan,
  tokens: readonly string[],
  index: number,
): void => {
  if (index >= tokens.length) return;
  scanFrom(scan, tokens, index + scanToken(scan, tokens, index));
};

/** `maia agent` reads its own arguments, global options included. */
const agentArguments = (arguments_: readonly string[]): ParsedArguments => ({
  help: false,
  json: false,
  jsonFlagCount: 0,
  noInput: false,
  tokens: arguments_,
});

/**
 * The global options, anywhere before `--`: `--json`, `--profile <name>`,
 * `--node <name>`, `--no-input`, `-h` and `--help`. After `--` every token
 * belongs to the command, `--json` included. `maia agent` reads its own
 * arguments.
 */
export const parseArguments = (
  arguments_: readonly string[],
): ParsedArguments => {
  if (arguments_[0] === "agent") return agentArguments(arguments_);
  const end = arguments_.indexOf("--");
  const head = end === -1 ? arguments_ : arguments_.slice(0, end);
  const scan: GlobalScan = { flags: new Map(), tokens: [], values: new Map() };
  scanFrom(scan, head, 0);
  if ((scan.flags.get("--no-input") ?? 0) > 1)
    throw new CliArgumentError("Option '--no-input' may be used only once.");
  const node = scan.values.get("--node");
  const profile = scan.values.get("--profile");
  const jsonFlagCount = scan.flags.get("--json") ?? 0;
  return {
    help: scan.flags.has("-h") || scan.flags.has("--help"),
    json: jsonFlagCount > 0,
    jsonFlagCount,
    noInput: scan.flags.has("--no-input"),
    ...(node === undefined ? {} : { node }),
    ...(profile === undefined ? {} : { profile }),
    tokens: [...scan.tokens, ...(end === -1 ? [] : arguments_.slice(end))],
  };
};

type OptionParseState = {
  readonly allowed: ReadonlySet<string>;
  readonly allowedFlags: ReadonlySet<string>;
  readonly flags: Set<string>;
  readonly options: Map<string, string>;
  pendingOption?: string;
  readonly positionals: string[];
  /** Options that may repeat; their values join with a comma. */
  readonly repeatable: ReadonlySet<string>;
};

const takeOptionValue = (state: OptionParseState, token: string): void => {
  const { options, pendingOption } = state;
  if (pendingOption === undefined) return;
  if (token.startsWith("--")) {
    throw new CliArgumentError(`Option '${pendingOption}' requires a value.`);
  }
  const earlier = options.get(pendingOption);
  options.set(
    pendingOption,
    earlier === undefined ? token : `${earlier},${token}`,
  );
  delete state.pendingOption;
};

const parseOptionToken = (state: OptionParseState, token: string): void => {
  if (state.pendingOption !== undefined) {
    takeOptionValue(state, token);
    return;
  }
  if (!token.startsWith("--")) {
    state.positionals.push(token);
    return;
  }
  if (state.allowedFlags.has(token)) {
    if (state.flags.has(token)) {
      throw new CliArgumentError(`Option '${token}' may be used only once.`);
    }
    state.flags.add(token);
    return;
  }
  if (!state.allowed.has(token)) {
    throw new CliArgumentError("The command contains an unknown option.");
  }
  if (state.options.has(token) && !state.repeatable.has(token)) {
    throw new CliArgumentError(`Option '${token}' may be used only once.`);
  }
  state.pendingOption = token;
};

/** `--name=value` is the same as `--name value` for options that take a value. */
const splitInlineValue = (
  token: string,
  allowed: ReadonlySet<string>,
): readonly string[] => {
  const separator = token.indexOf("=");
  if (!token.startsWith("--") || separator === -1) return [token];
  const name = token.slice(0, separator);
  return allowed.has(name) ? [name, token.slice(separator + 1)] : [token];
};

/** The options a command accepts: value options, bare flags, repeatable ones. */
export type OptionSpec = {
  readonly allowed: ReadonlySet<string>;
  readonly allowedFlags: ReadonlySet<string>;
  readonly repeatable: ReadonlySet<string>;
};

export const parseOptionsWith = (
  tokens: readonly string[],
  spec: OptionSpec,
): ParsedOptions => {
  const state: OptionParseState = {
    ...spec,
    flags: new Set(),
    options: new Map(),
    positionals: [],
  };
  tokens
    .flatMap((token) => splitInlineValue(token, spec.allowed))
    .forEach((token) => {
      parseOptionToken(state, token);
    });
  if (state.pendingOption !== undefined) {
    throw new CliArgumentError(
      `Option '${state.pendingOption}' requires a value.`,
    );
  }
  return {
    flags: state.flags,
    options: state.options,
    positionals: state.positionals,
  };
};

export const parseOptions = (
  tokens: readonly string[],
  allowed: ReadonlySet<string>,
  allowedFlags: ReadonlySet<string> = new Set(),
): ParsedOptions =>
  parseOptionsWith(tokens, { allowed, allowedFlags, repeatable: new Set() });

/** The usage error a command reports for wrong positional arguments; the CLI adds the command's usage. */
export const requirePositionals = (
  positionals: readonly string[],
  count: number,
): void => {
  if (positionals.length === count) return;
  throw new CliArgumentError(
    count === 0
      ? "The command takes no positional arguments."
      : `The command takes ${String(count)} positional argument${count === 1 ? "" : "s"}.`,
  );
};

/** A required argument is missing; the CLI adds the command's usage. */
export const missingArgument = (): CliArgumentError =>
  new CliArgumentError("A required argument is missing.");

/** A missing or unknown subcommand; the CLI adds the nearest group's usage. */
export const unknownCommand = (): CliArgumentError =>
  new CliArgumentError("The command is missing or unknown.");

export const requireNoArguments = (
  tokens: readonly string[],
  command: string,
): void => {
  if (tokens.length > 0) {
    throw new CliArgumentError(
      `${command} does not accept additional arguments.`,
    );
  }
};

/** A `--limit` from 1 to the top of the range (100 unless a list pages by more), or the default page. */
export const readPageSize = (
  value: string | undefined,
  maximum = 100,
): number => {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  const size = /^[1-9]\d{0,2}$/u.test(value) ? Number(value) : 0;
  if (size < 1 || size > maximum) {
    throw new CliArgumentError(
      `Option '--limit' must be an integer from 1 to ${String(maximum)}.`,
    );
  }
  return size;
};

const readInt64 = (value: string, errorMessage: string): string => {
  if (!/^(?:0|[1-9]\d*)$/u.test(value) || BigInt(value) > MAX_SIGNED_INT_64) {
    throw new CliArgumentError(errorMessage);
  }
  return value;
};

export const readCursor = (value = "0"): string =>
  readInt64(
    value,
    "Option '--after' must be a non-negative signed 64-bit integer cursor.",
  );

export const readRevisionOption = (
  value: string | undefined,
  option: `--${string}`,
): string => {
  if (value === undefined) {
    throw new CliArgumentError(`Option '${option}' is required.`);
  }
  return readInt64(
    value,
    `Option '${option}' must be a non-negative signed 64-bit integer.`,
  );
};

/**
 * Checks `--permission` with the caller's validator, which wraps the SDK schema
 * that `session create` and `import adopt` load. A value no vendor defines never
 * reaches the Node, and help and startup never load the SDK.
 */
export const readPermission = <TPermission extends string>(
  permission: string | undefined,
  validate: (permission: string) => TPermission | undefined,
): { readonly permission?: TPermission } => {
  if (permission === undefined) return {};
  const valid = validate(permission);
  if (valid === undefined)
    throw new CliArgumentError(
      "Option '--permission' must be a permission mode Claude Code or Codex defines.",
    );
  return { permission: valid };
};

export const readExpectedRevision = (value: string | undefined): string =>
  readRevisionOption(value, "--expected-revision");

/**
 * The revision to replace, when given. A retry with `--command-id` must name
 * the revision of its first attempt: a revision read again would be the one
 * that attempt wrote, and the Node would refuse the retry as other input.
 */
export const readOptionalRevision = (
  options: ReadonlyMap<string, string>,
): string | undefined => {
  const value = options.get("--expected-revision");
  if (value === undefined && options.has("--command-id"))
    throw new CliArgumentError(
      "Option '--command-id' needs '--expected-revision' with the revision of the first attempt.",
    );
  return value === undefined ? undefined : readExpectedRevision(value);
};

const DURATION = /^([1-9]\d{0,5})(s|m|h)$/u;
const unitSeconds = (unit: string | undefined): number => {
  if (unit === "h") return 3600;
  return unit === "m" ? 60 : 1;
};

const describeSeconds = (seconds: number): string => {
  if (seconds % 3600 === 0) return `${String(seconds / 3600)}h`;
  return seconds % 60 === 0
    ? `${String(seconds / 60)}m`
    : `${String(seconds)}s`;
};

/** A duration such as `30s`, `10m` or `1h`, in seconds within a range. */
export const readDuration = (
  value: string,
  option: `--${string}`,
  range: { readonly max: number; readonly min: number },
): number => {
  const match = DURATION.exec(value);
  const seconds = match === null ? 0 : Number(match[1]) * unitSeconds(match[2]);
  if (seconds < range.min || seconds > range.max)
    throw new CliArgumentError(
      `Option '${option}' must be a duration from ${describeSeconds(range.min)} to ${describeSeconds(range.max)}, such as 30s, 10m or 1h.`,
    );
  return seconds;
};

const DEFAULT_WAIT_SECONDS = 600;
const MAX_WAIT_SECONDS = 86_400;

/** `--timeout` of a wait: 10 minutes unless given, at most 24 hours. */
export const readWaitTimeoutSeconds = (value: string | undefined): number =>
  value === undefined
    ? DEFAULT_WAIT_SECONDS
    : readDuration(value, "--timeout", { max: MAX_WAIT_SECONDS, min: 1 });

/**
 * One token's role in a leaf's arguments: a positional, a flag, or the value
 * of a value option at `index` (`inline` when written `--name=value`).
 */
export type ArgumentToken =
  | {
      readonly index: number;
      readonly inline: boolean;
      readonly kind: "value";
      readonly name: string;
    }
  | { readonly index: number; readonly kind: "flag"; readonly name: string }
  | { readonly index: number; readonly kind: "positional" };

type TokenWalk = {
  readonly pending?: string;
  readonly roles: readonly ArgumentToken[];
};

const tokenRole = (
  token: string,
  index: number,
  valueOptions: ReadonlySet<string>,
): ArgumentToken | { readonly pending: string } => {
  if (!token.startsWith("--")) return { index, kind: "positional" };
  const [name = token, ...value] = splitInlineValue(token, valueOptions);
  if (value.length > 0) return { index, inline: true, kind: "value", name };
  return valueOptions.has(name)
    ? { pending: name }
    : { index, kind: "flag", name };
};

/**
 * Each token's role up to `--`, read the way `parseOptions` reads options:
 * a value option takes the next token or its inline `=value`.
 */
export const tokenizeArguments = (
  tokens: readonly string[],
  valueOptions: ReadonlySet<string>,
): readonly ArgumentToken[] => {
  const end = tokens.indexOf("--");
  return tokens.slice(0, end === -1 ? tokens.length : end).reduce<TokenWalk>(
    ({ pending, roles }, token, index) => {
      if (pending !== undefined)
        return {
          roles: [
            ...roles,
            { index, inline: false, kind: "value", name: pending },
          ],
        };
      const role = tokenRole(token, index, valueOptions);
      return "pending" in role
        ? { pending: role.pending, roles }
        : { roles: [...roles, role] };
    },
    { roles: [] },
  ).roles;
};

import { Buffer } from "node:buffer";

import * as Data from "effect/Data";

const MAX_ARGUMENT_BYTES = 16 * 1024;
const MAX_ARGUMENT_COUNT = 32;
const MAX_TOKEN_BYTES = 4096;
const MAX_SIGNED_INT_64 = 9_223_372_036_854_775_807n;
const DEFAULT_PAGE_SIZE = 2;

export type ParsedArguments = {
  /** `-h` or `--help` appeared before `--`. */
  readonly help: boolean;
  readonly json: boolean;
  readonly jsonFlagCount: number;
  /** The registered remote Node that `--node` addresses, if any. */
  readonly node?: string;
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

export const argumentsAreBounded = (arguments_: readonly string[]): boolean =>
  arguments_.length <= MAX_ARGUMENT_COUNT &&
  arguments_.every(
    (argument) => Buffer.byteLength(argument, "utf8") <= MAX_TOKEN_BYTES,
  ) &&
  arguments_.reduce(
    (total, argument) => total + Buffer.byteLength(argument, "utf8"),
    0,
  ) <= MAX_ARGUMENT_BYTES;

const PROFILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const NODE_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/u;
type LeadingOption = "--node" | "--profile";

const patternFor = (option: LeadingOption): RegExp =>
  option === "--node" ? NODE_PATTERN : PROFILE_PATTERN;

const isLeadingOption = (token: string | undefined): token is LeadingOption =>
  token === "--node" || token === "--profile";

const readLeadingOption = (
  prefix: readonly string[],
  option: LeadingOption,
): string | undefined => {
  const indexes = prefix.flatMap((token, index) =>
    token === option ? [index] : [],
  );
  if (indexes.length > 1) {
    throw new CliArgumentError(`Option '${option}' may be used only once.`);
  }
  const index = indexes[0];
  if (index === undefined) return undefined;
  const value = prefix[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new CliArgumentError(`Option '${option}' requires a value.`);
  }
  if (!patternFor(option).test(value)) {
    throw new CliArgumentError(`Option '${option}' is invalid.`);
  }
  return value;
};

/** `--json`, `--profile <name>` and `--node <name>` before the command. */
const extractLeadingOptions = (
  arguments_: readonly string[],
): {
  readonly node?: string;
  readonly profile?: string;
  readonly tokens: readonly string[];
} => {
  const commandIndex = arguments_.findIndex(
    (token, index) =>
      token !== "--json" &&
      !isLeadingOption(token) &&
      !isLeadingOption(arguments_[index - 1]),
  );
  const prefixEnd = commandIndex === -1 ? arguments_.length : commandIndex;
  const prefix = arguments_.slice(0, prefixEnd);
  const node = readLeadingOption(prefix, "--node");
  const profile = readLeadingOption(prefix, "--profile");
  return {
    ...(node === undefined ? {} : { node }),
    ...(profile === undefined ? {} : { profile }),
    tokens: [
      ...prefix.filter(
        (token, index) =>
          !isLeadingOption(token) && !isLeadingOption(prefix[index - 1]),
      ),
      ...arguments_.slice(prefixEnd),
    ],
  };
};

const HELP_FLAGS: ReadonlySet<string> = new Set(["-h", "--help"]);

/**
 * `--node`, `--profile`, `-h` and `--help` may appear anywhere before `--`;
 * the CLI never reads them after it, and `-h` and `--help` are never an
 * option's value. The CLI reads `--json` anywhere, as before.
 */
const optionEnd = (tokens: readonly string[]): number => {
  const end = tokens.indexOf("--");
  return end === -1 ? tokens.length : end;
};

/**
 * Takes one global option after the command path. A leading one already
 * taken counts as its single use.
 */
export const takeGlobalOption = (
  tokens: readonly string[],
  option: LeadingOption,
  leading?: string,
): { readonly tokens: readonly string[]; readonly value?: string } => {
  const end = optionEnd(tokens);
  const index = tokens.indexOf(option);
  if (index === -1 || index >= end) {
    return { tokens, ...(leading === undefined ? {} : { value: leading }) };
  }
  if (
    leading !== undefined ||
    tokens.slice(0, end).includes(option, index + 1)
  ) {
    throw new CliArgumentError(`Option '${option}' may be used only once.`);
  }
  const value = readLeadingOption(tokens.slice(index, end), option);
  return {
    tokens: [...tokens.slice(0, index), ...tokens.slice(index + 2)],
    ...(value === undefined ? {} : { value }),
  };
};

export const parseArguments = (
  arguments_: readonly string[],
): ParsedArguments => {
  if (arguments_[0] === "agent") {
    return { help: false, json: false, jsonFlagCount: 0, tokens: arguments_ };
  }
  const extracted = extractLeadingOptions(arguments_);
  const node = takeGlobalOption(extracted.tokens, "--node", extracted.node);
  const end = optionEnd(node.tokens);
  const head = node.tokens.slice(0, end);
  const jsonFlagCount = extracted.tokens.filter(
    (argument) => argument === "--json",
  ).length;
  return {
    help: head.some((token) => HELP_FLAGS.has(token)),
    json: jsonFlagCount > 0,
    jsonFlagCount,
    ...(node.value === undefined ? {} : { node: node.value }),
    ...(extracted.profile === undefined ? {} : { profile: extracted.profile }),
    tokens: [
      ...head.filter((token) => !HELP_FLAGS.has(token)),
      ...node.tokens.slice(end),
    ].filter((argument) => argument !== "--json"),
  };
};

type OptionParseState = {
  readonly allowed: ReadonlySet<string>;
  readonly allowedFlags: ReadonlySet<string>;
  readonly flags: Set<string>;
  readonly options: Map<string, string>;
  pendingOption?: string;
  readonly positionals: string[];
};

const parseOptionToken = (state: OptionParseState, token: string): void => {
  if (state.pendingOption !== undefined) {
    if (token.startsWith("--")) {
      throw new CliArgumentError(
        `Option '${state.pendingOption}' requires a value.`,
      );
    }
    state.options.set(state.pendingOption, token);
    delete state.pendingOption;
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
  if (state.options.has(token)) {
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

export const parseOptions = (
  tokens: readonly string[],
  allowed: ReadonlySet<string>,
  allowedFlags: ReadonlySet<string> = new Set(),
): ParsedOptions => {
  const state: OptionParseState = {
    allowed,
    allowedFlags,
    flags: new Set(),
    options: new Map(),
    positionals: [],
  };
  tokens
    .flatMap((token) => splitInlineValue(token, allowed))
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

export const readPageSize = (value: string | undefined): number => {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  if (!/^(?:[1-9]|[1-9]\d|100)$/u.test(value)) {
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 100.",
    );
  }
  return Number(value);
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

export const readExpectedRevision = (value: string | undefined): string =>
  readRevisionOption(value, "--expected-revision");

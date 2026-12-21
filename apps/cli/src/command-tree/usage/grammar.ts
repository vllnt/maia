/**
 * Every tree leaf states its arguments in one usage grammar: `<x>` is a
 * value, `[...]` is optional, `(a | b)` requires one alternative,
 * `--flag <value>` takes a value and `...` repeats. This module reads that
 * grammar into typed arguments.
 */

import { EXECUTOR_IDS } from "@maiaos/sdk/executor";

export type TreeArgument = {
  readonly choices?: readonly string[];
  readonly max?: number;
  readonly min?: number;
  readonly name: string;
  /** Arguments sharing a number are alternatives (one of them when required); the usage gives the grouping. */
  readonly oneOf?: number;
  readonly repeated?: true;
  readonly required?: true;
  /** Absent for free text, and for an option without a value. */
  readonly type?: string;
  /** The value placeholder of an option that takes one. */
  readonly value?: string;
};

export type TreeForm = {
  readonly args: readonly TreeArgument[];
  readonly path: readonly string[];
};

type Scope = { readonly oneOf?: number; readonly optional: boolean };

const PATH_WORD = /^[a-z][a-z0-9-]*$/u;
const RANGE = /^<(\d+)\.\.(\d+)(?: [a-z]+)?>$/u;
const CHOICES = /^<([a-z0-9-]+(?:\|[a-z0-9-]+)+)>$/u;
const LIST = /^<([a-z-]+)>\[,<[a-z-]+>\.\.\.\]$/u;

/**
 * Splits on a separator outside brackets, so a group stays one token. An
 * alternative's `|` follows a space; `-e|--extension` names one option.
 */
const splitTopLevel = (text: string, separator: " " | "|"): string[] => {
  const cuts = (text.match(/./gsu) ?? []).reduce<{
    readonly depth: number;
    readonly indexes: readonly number[];
  }>(
    (state, character, index) => {
      if ("[(<".includes(character))
        return { ...state, depth: state.depth + 1 };
      if ("])>".includes(character))
        return { ...state, depth: state.depth - 1 };
      return character === separator &&
        state.depth === 0 &&
        (separator === " " || text[index - 1] === " ")
        ? { ...state, indexes: [...state.indexes, index] }
        : state;
    },
    { depth: 0, indexes: [] },
  ).indexes;
  return [-1, ...cuts]
    .map((cut, position) => text.slice(cut + 1, cuts[position] ?? text.length))
    .map((part) => part.trim())
    .filter((part) => part !== "");
};

const NAMED_TYPES: readonly (readonly [RegExp, string])[] = [
  [/^(?:revision|epoch|n|port)$/u, "integer"],
  [/cursor$/u, "cursor"],
  [/(?:^|-)id$/u, "id"],
  [/(?:path|repository|dir|executable|\.json)$/u, "path"],
  [/^url$/u, "url"],
  [/^duration$/u, "duration"],
  [/^(?:digest|sha256)$/u, "digest"],
  [/(?:timestamp|recorded-at)$/u, "timestamp"],
];

/** The type and bounds a value placeholder admits. */
const describeValue = (
  value: string,
): Pick<TreeArgument, "choices" | "max" | "min" | "type"> => {
  const range = RANGE.exec(value);
  if (range !== null)
    return { max: Number(range[2]), min: Number(range[1]), type: "integer" };
  const choices = CHOICES.exec(value);
  if (choices !== null)
    return { choices: (choices[1] ?? "").split("|"), type: "choice" };
  if (LIST.test(value)) return { type: "list" };
  if (!value.startsWith("<")) {
    return value.includes(",")
      ? { choices: value.split(","), type: "list" }
      : { choices: [value], type: "choice" };
  }
  const name = /^<([a-z0-9.-]+)>$/u.exec(value)?.[1];
  const named =
    name === undefined
      ? undefined
      : NAMED_TYPES.find(([pattern]) => pattern.test(name));
  return named === undefined ? {} : { type: named[1] };
};

type ParseState = { groups: number; readonly output: TreeArgument[] };

const pushArgument = (
  state: ParseState,
  argument: TreeArgument,
  scope: Scope,
): void => {
  if (state.output.some((existing) => existing.name === argument.name)) return;
  state.output.push({
    ...argument,
    ...(scope.oneOf === undefined ? {} : { oneOf: scope.oneOf }),
    ...(scope.optional ? {} : { required: true }),
  });
};

const isValueToken = (token: string | undefined): token is string =>
  token !== undefined && !/^[-[(|]/u.test(token);

const parseGroup = (state: ParseState, token: string, scope: Scope): void => {
  const alternatives = splitTopLevel(token.slice(1, -1), "|");
  const oneOf = alternatives.length > 1 ? (state.groups += 1) : scope.oneOf;
  alternatives.forEach((alternative) => {
    parseSequence(state, splitTopLevel(alternative, " "), {
      optional: scope.optional || token.startsWith("["),
      ...(oneOf === undefined ? {} : { oneOf }),
    });
  });
};

/** Reads an option, with the value after it when it takes one; returns the tokens it used. */
const parseOption = (
  state: ParseState,
  [token = "", next]: readonly string[],
  scope: Scope,
): number => {
  const name = token.split("|").at(-1) ?? token;
  if (!isValueToken(next)) {
    pushArgument(state, { name }, scope);
    return 1;
  }
  pushArgument(state, { name, value: next, ...describeValue(next) }, scope);
  return 2;
};

/** Reads one token, or an option and its value; returns the tokens it used. */
const parseToken = (
  state: ParseState,
  tokens: readonly string[],
  scope: Scope,
): number => {
  const [token = ""] = tokens;
  if (token.startsWith("[") || token.startsWith("(")) {
    parseGroup(state, token, scope);
  } else if (token === "--") {
    pushArgument(state, { name: "--", type: "separator" }, scope);
  } else if (token.startsWith("-")) {
    return parseOption(state, tokens, scope);
  } else {
    const name = token.replace(/\.\.\.$/u, "");
    pushArgument(
      state,
      {
        name,
        ...(name.startsWith("<") ? describeValue(name) : {}),
        ...(token.endsWith("...") ? { repeated: true as const } : {}),
      },
      scope,
    );
  }
  return 1;
};

const parseSequence = (
  state: ParseState,
  tokens: readonly string[],
  scope: Scope,
): void => {
  if (tokens.length === 0) return;
  parseSequence(state, tokens.slice(parseToken(state, tokens, scope)), scope);
};

/** Reads one usage (path words, then its grammar) into typed arguments. */
export const parseUsage = (usage: string): TreeForm => {
  const tokens = splitTopLevel(usage, " ");
  const boundary = tokens.findIndex((token) => !PATH_WORD.test(token));
  const pathLength = boundary === -1 ? tokens.length : boundary;
  const state: ParseState = { groups: 0, output: [] };
  parseSequence(state, tokens.slice(pathLength), { optional: false });
  return { args: state.output, path: tokens.slice(0, pathLength) };
};

const SAMPLE_VALUES: readonly (readonly [RegExp, string])[] = [
  [/^<command-id>$/u, "cmd-1"],
  // The ids' own entry, so the help and version path never loads the SDK.
  [/^<executor-id>$/u, EXECUTOR_IDS.codex],
  [/^<(?:[a-z]+-)*([a-z]+)-id>$/u, "$1_1"],
  [/^<relative-path>$/u, "README.md"],
  [/^<absolute-executable>$/u, "/usr/bin/env"],
  [/^<url>$/u, "https://example.com"],
  [/^<id>$/u, "id-1"],
  [/^<timestamp>$/u, "2026-01-01T00:00:00Z"],
  [/^<duration>$/u, "30s"],
  [/^<text>$|^<answer>$/u, "'text'"],
];

const sampleFor = (argument: TreeArgument): string => {
  const raw = argument.value ?? argument.name;
  if (argument.choices !== undefined) return argument.choices[0] ?? raw;
  if (argument.min !== undefined) return String(argument.min);
  const sample = SAMPLE_VALUES.find(([pattern]) => pattern.test(raw));
  if (sample !== undefined) return raw.replace(sample[0], sample[1]);
  if (argument.type === "integer" || argument.type === "cursor") return "1";
  if (argument.type === "path") return ".";
  return raw.replaceAll(/[<>]/gu, "").replace(/\[.*$/u, "");
};

const isBareOption = (argument: TreeArgument): boolean =>
  argument.type === "separator" ||
  (argument.name.startsWith("-") && argument.value === undefined);

/** A runnable-looking example of one form: its path and required arguments. */
export const exampleFor = (form: TreeForm): string => {
  const seen = new Set<number>();
  const words = form.args.flatMap((argument) => {
    if (argument.required === undefined) return [];
    if (argument.oneOf !== undefined) {
      if (seen.has(argument.oneOf)) return [];
      seen.add(argument.oneOf);
    }
    if (isBareOption(argument)) return [argument.name];
    const sample = sampleFor(argument);
    return argument.name.startsWith("-") ? [argument.name, sample] : [sample];
  });
  return ["maia", ...form.path, ...words].join(" ");
};

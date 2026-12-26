import type { createAgentSessionRuntime } from "@earendil-works/pi-coding-agent";

import type { MaiaAgentThinkingLevel } from "../runtime/index.js";

const THINKING_LEVELS = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

export type AgentOptions = {
  readonly continueSession: boolean;
  readonly extensionFlagValues: ReadonlyMap<string, boolean | string>;
  readonly extensionPaths: readonly string[];
  readonly help: boolean;
  readonly jsonEvents: boolean;
  readonly model?: string;
  /** `--no-extensions` parses and changes nothing: Maia discovers no extensions. */
  readonly noExtensions: boolean;
  readonly noSession: boolean;
  readonly print: boolean;
  readonly prompt?: string;
  /** `--rpc`: Pi's official RPC mode on stdin and stdout, which Maia Node drives. */
  readonly rpc: boolean;
  readonly thinkingLevel?: MaiaAgentThinkingLevel;
  readonly verbose: boolean;
  readonly version: boolean;
};

const readOptionValue = (
  arguments_: readonly string[],
  index: number,
  option: string,
): string => {
  const value = arguments_[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`Option '${option}' requires a value.`);
  }
  return value;
};

type AgentParseState = AgentOptions & {
  readonly optionsEnded: boolean;
  readonly promptTokens: readonly string[];
};

const initialParseState: AgentParseState = {
  continueSession: false,
  extensionFlagValues: new Map(),
  extensionPaths: [],
  help: false,
  jsonEvents: false,
  noExtensions: false,
  noSession: false,
  optionsEnded: false,
  print: false,
  promptTokens: [],
  rpc: false,
  verbose: false,
  version: false,
};

const parseThinkingLevel = (value: string): MaiaAgentThinkingLevel => {
  if (THINKING_LEVELS.has(value)) return value as MaiaAgentThinkingLevel;
  throw new Error(
    "Option '--effort' must be off, minimal, low, medium, high, or xhigh.",
  );
};

const flagUpdate = (argument: string): Partial<AgentParseState> => {
  if (argument === "--continue" || argument === "-c") {
    return { continueSession: true };
  }
  if (argument === "--help" || argument === "-h") return { help: true };
  if (argument === "--version" || argument === "-v") return { version: true };
  if (argument === "--json-events") return { jsonEvents: true, print: true };
  if (argument === "-ne" || argument === "--no-extensions") {
    return { noExtensions: true };
  }
  if (argument === "--no-session") return { noSession: true };
  if (argument === "--print" || argument === "-p") return { print: true };
  if (argument === "--rpc") return { rpc: true };
  if (argument === "--verbose") return { verbose: true };
  throw new Error(`Unknown maia agent option: ${argument}`);
};

const extensionFlagUpdate = (
  arguments_: readonly string[],
  argument: string,
  current: ReadonlyMap<string, boolean | string>,
): { readonly consumed: number; readonly update: Partial<AgentParseState> } => {
  const separator = argument.indexOf("=");
  const name = argument.slice(2, separator === -1 ? undefined : separator);
  if (name.length === 0) throw new Error("Extension flag name is empty.");
  const next = arguments_[1];
  const value = (() => {
    if (separator !== -1) return argument.slice(separator + 1);
    return next !== undefined && !next.startsWith("-") && !next.startsWith("@")
      ? next
      : true;
  })();
  return {
    consumed: separator === -1 && value !== true ? 2 : 1,
    update: {
      extensionFlagValues: new Map(current).set(name, value),
    },
  };
};

/** `--thinking` and `-ne` are the deprecated spellings of `--effort` and `--no-extensions`; each stays for one canary. */
const VALUE_OPTIONS = new Set([
  "--effort",
  "--extension",
  "-e",
  "--model",
  "--thinking",
]);
const KNOWN_LONG_FLAGS = new Set([
  "--continue",
  "--help",
  "--json-events",
  "--no-extensions",
  "--no-session",
  "--print",
  "--rpc",
  "--verbose",
  "--version",
]);

const valueOptionUpdate = (
  arguments_: readonly string[],
  argument: string,
  state: AgentParseState,
): Partial<AgentParseState> => {
  const value = readOptionValue(arguments_, 0, argument);
  if (argument === "--extension" || argument === "-e") {
    return { extensionPaths: [...state.extensionPaths, value] };
  }
  if (argument === "--model") return { model: value };
  return { thinkingLevel: parseThinkingLevel(value) };
};

const optionUpdate = (
  arguments_: readonly string[],
  argument: string,
  state: AgentParseState,
): { readonly consumed: number; readonly update: Partial<AgentParseState> } => {
  if (VALUE_OPTIONS.has(argument)) {
    return {
      consumed: 2,
      update: valueOptionUpdate(arguments_, argument, state),
    };
  }
  if (argument.startsWith("--") && !KNOWN_LONG_FLAGS.has(argument)) {
    return extensionFlagUpdate(arguments_, argument, state.extensionFlagValues);
  }
  return { consumed: 1, update: flagUpdate(argument) };
};

const parseAgentTokens = (
  arguments_: readonly string[],
  state: AgentParseState = initialParseState,
): AgentParseState => {
  const argument = arguments_[0];
  if (argument === undefined) return state;
  if (state.optionsEnded || (!argument.startsWith("-") && argument !== "-ne")) {
    return parseAgentTokens(arguments_.slice(1), {
      ...state,
      promptTokens: [...state.promptTokens, argument],
    });
  }
  if (argument === "--") {
    return parseAgentTokens(arguments_.slice(1), {
      ...state,
      optionsEnded: true,
    });
  }
  const { consumed, update } = optionUpdate(arguments_, argument, state);
  return parseAgentTokens(arguments_.slice(consumed), { ...state, ...update });
};

export const parseAgentOptions = (
  arguments_: readonly string[],
): AgentOptions => {
  const state = parseAgentTokens(arguments_);
  if (state.rpc && (state.print || state.promptTokens.length > 0)) {
    throw new Error(
      "Option '--rpc' takes its prompts on stdin: it cannot be combined with '--print', '--json-events' or a prompt.",
    );
  }
  if (state.continueSession && state.noSession) {
    throw new Error(
      "Options '--continue' and '--no-session' cannot be combined.",
    );
  }
  if (
    state.print &&
    !state.help &&
    !state.version &&
    state.extensionFlagValues.size === 0 &&
    state.promptTokens.length === 0
  ) {
    throw new Error("Print mode requires a prompt.");
  }
  const { optionsEnded: _, promptTokens, ...options } = state;
  return {
    ...options,
    ...(promptTokens.length === 0 ? {} : { prompt: promptTokens.join(" ") }),
  };
};

const SHORT_FLAGS = new Set(["-c", "-h", "-ne", "-p", "-v"]);

const registeredBooleanFlags = (
  runtime: Awaited<ReturnType<typeof createAgentSessionRuntime>>,
): ReadonlySet<string> =>
  new Set(
    runtime.services.resourceLoader
      .getExtensions()
      .extensions.flatMap((extension) =>
        [...extension.flags.values()]
          .filter(({ type }) => type === "boolean")
          .map(({ name }) => name),
      ),
  );

type PromptParseState = {
  readonly optionsEnded: boolean;
  readonly prompt: readonly string[];
};

const extensionFlagConsumesValue = (
  argument: string,
  booleanFlags: ReadonlySet<string>,
): boolean =>
  !KNOWN_LONG_FLAGS.has(argument) &&
  !SHORT_FLAGS.has(argument) &&
  !argument.includes("=") &&
  !booleanFlags.has(argument.slice(2));

const resolvePromptTokens = (
  arguments_: readonly string[],
  booleanFlags: ReadonlySet<string>,
  state: PromptParseState,
): readonly string[] => {
  const argument = arguments_[0];
  if (argument === undefined) return state.prompt;
  if (argument === "--") {
    return resolvePromptTokens(arguments_.slice(1), booleanFlags, {
      ...state,
      optionsEnded: true,
    });
  }
  if (state.optionsEnded || !argument.startsWith("-")) {
    return resolvePromptTokens(arguments_.slice(1), booleanFlags, {
      ...state,
      prompt: [...state.prompt, argument],
    });
  }
  const consumed =
    VALUE_OPTIONS.has(argument) ||
    extensionFlagConsumesValue(argument, booleanFlags)
      ? 2
      : 1;
  return resolvePromptTokens(arguments_.slice(consumed), booleanFlags, state);
};

const resolvePrompt = (
  arguments_: readonly string[],
  booleanFlags: ReadonlySet<string>,
): string | undefined => {
  const prompt = resolvePromptTokens(arguments_, booleanFlags, {
    optionsEnded: false,
    prompt: [],
  });
  return prompt.length === 0 ? undefined : prompt.join(" ");
};

export const resolveAgentPrompt = (
  arguments_: readonly string[],
  booleanFlags: ReadonlySet<string>,
): string | undefined => resolvePrompt(arguments_, booleanFlags);

export const withResolvedPrompt = (
  arguments_: readonly string[],
  options: AgentOptions,
  runtime: Awaited<ReturnType<typeof createAgentSessionRuntime>>,
): AgentOptions => {
  const { prompt: _, ...withoutPrompt } = options;
  const prompt = resolvePrompt(arguments_, registeredBooleanFlags(runtime));
  if (
    options.print &&
    !options.help &&
    !options.version &&
    prompt === undefined
  ) {
    throw new Error("Print mode requires a prompt.");
  }
  return prompt === undefined ? withoutPrompt : { ...withoutPrompt, prompt };
};

import { createHash } from "node:crypto";
import { join, resolve } from "node:path";

import {
  createAgentSessionRuntime,
  InteractiveMode,
  runPrintMode,
  runRpcMode,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { ConfigProvider, Effect } from "effect";

import { readProfileConfig } from "../config/index.js";
import {
  DEFAULT_PROFILE,
  resolveMaiaAgentDirectory,
  resolveMaiaAuthPath,
} from "../home/index.js";
import { digestAgentResource } from "../resources/index.js";
import {
  bindMaiaOwnedPiAgentDirectory,
  createMaiaAgentRuntimeFactory,
  enforcePiStartupNetworkPolicy,
  type MaiaAgentThinkingLevel,
} from "../runtime/index.js";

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

export type AgentIo = {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
};

export type RunMaiaAgentOptions = {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly io?: AgentIo;
  readonly stdinIsTty?: boolean;
  readonly stdoutIsTty?: boolean;
};

const defaultIo: AgentIo = {
  stderr: (text) => process.stderr.write(text),
  stdout: (text) => process.stdout.write(text),
};

const usage =
  "Usage: maia agent [--continue] [-e|--extension <path>] [--no-extensions] [--model <provider/model>] [--effort <level>] [--print|--json-events|--rpc] [--no-session] [--verbose] [extension flags] [--] [prompt]\n       maia agent login\n       maia agent skill digest <path>  Print a Skill's digest for pinning.";
const LOGIN_USAGE = "Usage: maia agent login";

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

const withResolvedPrompt = (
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

const sessionDirectory = (agentDirectory: string, cwd: string): string =>
  join(
    agentDirectory,
    "sessions",
    createHash("sha256").update(resolve(cwd)).digest("hex"),
  );

const createSessionManager = (
  options: AgentOptions,
  cwd: string,
  directory: string,
): SessionManager => {
  if (options.noSession) return SessionManager.inMemory(cwd);
  return options.continueSession
    ? SessionManager.continueRecent(cwd, directory)
    : SessionManager.create(cwd, directory);
};

const formatAgentHelp = (
  runtime: Awaited<ReturnType<typeof createAgentSessionRuntime>>,
): string => {
  const flags = runtime.services.resourceLoader
    .getExtensions()
    .extensions.flatMap((extension) => [...extension.flags.values()]);
  const extensionFlags =
    flags.length > 0
      ? `\nExtension CLI flags:\n${flags
          .map(
            (flag) =>
              `  --${flag.name}${flag.type === "string" ? " <value>" : ""}${flag.description === undefined ? "" : `  ${flag.description}`}`,
          )
          .join("\n")}\n`
      : "";
  return `${usage}\n\nPi-compatible extension surface:\n  -e, --extension <path>   Load an explicit extension\n  --no-extensions          No effect: Maia discovers no extensions\n  --<extension-flag>       Pass a registered extension flag\n${extensionFlags}`;
};

const runRuntime = async (
  runtime: Awaited<ReturnType<typeof createAgentSessionRuntime>>,
  options: AgentOptions,
  io: AgentIo,
): Promise<number> => {
  try {
    if (options.help) {
      io.stdout(formatAgentHelp(runtime));
      return 0;
    }
    if (options.rpc || options.print) {
      return await (options.rpc
        ? runRpcMode(runtime)
        : runPrintMode(runtime, {
            initialMessage: options.prompt,
            mode: options.jsonEvents ? "json" : "text",
          }));
    }
    await new InteractiveMode(runtime, {
      initialMessage: options.prompt,
      verbose: options.verbose,
    }).run();
    return 0;
  } finally {
    await runtime.dispose();
  }
};

/**
 * The model the `config.toml` of the profile `MAIA_PROFILE` names gives. No
 * file means no model; an invalid file fails the start, naming the file.
 */
const configuredAgentModel = (environment: NodeJS.ProcessEnv) =>
  readProfileConfig(environment.MAIA_PROFILE || DEFAULT_PROFILE).pipe(
    Effect.map(({ config }) => config.agent.model),
    Effect.provide(NodeFileSystem.layer),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord(environment),
    ),
  );

const resolveAgentDirectory = (
  options: RunMaiaAgentOptions,
): {
  readonly agentDirectory: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
} => {
  const cwd = resolve(options.cwd ?? process.cwd());
  const environment = options.env ?? process.env;
  const agentDirectory = resolveMaiaAgentDirectory(environment);
  bindMaiaOwnedPiAgentDirectory(agentDirectory);
  return { agentDirectory, cwd, environment };
};

const isTty = (value: boolean | undefined, fallback: boolean | undefined) =>
  Boolean(value ?? fallback);

const isInteractiveTerminal = (options: RunMaiaAgentOptions): boolean =>
  isTty(options.stdinIsTty, process.stdin.isTTY) &&
  isTty(options.stdoutIsTty, process.stdout.isTTY);

const runtimeFactoryInput = (
  parsed: AgentOptions,
  cwd: string,
  environment: NodeJS.ProcessEnv,
) => ({
  authPath: resolveMaiaAuthPath(environment),
  extensionFlagValues: parsed.extensionFlagValues,
  extensionPaths: parsed.extensionPaths.map((path) => resolve(cwd, path)),
  ...(parsed.model === undefined ? {} : { model: parsed.model }),
  persistAuth: true,
  rpc: parsed.rpc,
  standalone: !parsed.rpc,
  ...(parsed.thinkingLevel === undefined
    ? {}
    : { thinkingLevel: parsed.thinkingLevel }),
  verbose: parsed.verbose,
});

/** The options with the profile's model when the command line names none. */
const withConfiguredModel = (
  parsed: AgentOptions,
  environment: NodeJS.ProcessEnv,
) =>
  parsed.model === undefined
    ? Effect.map(configuredAgentModel(environment), (model) =>
        model === undefined ? parsed : { ...parsed, model },
      )
    : Effect.succeed(parsed);

const createSessionRuntime = async (
  arguments_: readonly string[],
  options: RunMaiaAgentOptions,
) => {
  const parsed = parseAgentOptions(arguments_);
  const { agentDirectory, cwd, environment } = resolveAgentDirectory(options);
  const runtime = await Effect.runPromise(
    Effect.flatMap(withConfiguredModel(parsed, environment), (configured) =>
      Effect.tryPromise({
        catch: (error) => error,
        try: () =>
          createAgentSessionRuntime(
            createMaiaAgentRuntimeFactory(
              runtimeFactoryInput(configured, cwd, environment),
            ),
            {
              agentDir: agentDirectory,
              cwd,
              sessionManager: createSessionManager(
                parsed,
                cwd,
                sessionDirectory(agentDirectory, cwd),
              ),
            },
          ),
      }),
    ),
  );
  return { parsed, runtime };
};

const runAgentSession = async (
  arguments_: readonly string[],
  options: RunMaiaAgentOptions,
): Promise<number> => {
  const { parsed, runtime } = await createSessionRuntime(arguments_, options);
  return runRuntime(
    runtime,
    withResolvedPrompt(arguments_, parsed, runtime),
    options.io ?? defaultIo,
  );
};

const runLoginCommand = async (
  arguments_: readonly string[],
  options: RunMaiaAgentOptions,
  io: AgentIo,
): Promise<number> => {
  if (
    arguments_.length === 1 &&
    (arguments_[0] === "-h" || arguments_[0] === "--help")
  ) {
    io.stdout(`${LOGIN_USAGE}\n`);
    return 0;
  }
  if (arguments_.length > 0) {
    throw new Error(LOGIN_USAGE);
  }
  if (!isInteractiveTerminal(options)) {
    throw new Error(
      "Login requires an interactive terminal. Run maia agent and enter /login.",
    );
  }
  io.stdout(
    "Type /login to authenticate. Credentials are stored in Maia-owned auth.json.\n",
  );
  return runAgentSession(["--no-session"], options);
};

const runDigestCommand = async (
  arguments_: readonly string[],
  io: AgentIo,
): Promise<number> => {
  const path = arguments_[0];
  if (path === undefined || arguments_.length !== 1) {
    throw new Error("Usage: maia agent skill digest <path>");
  }
  io.stdout(`${await digestAgentResource(path)}\n`);
  return 0;
};

export const runMaiaAgent = async (
  arguments_: readonly string[],
  options: RunMaiaAgentOptions = {},
): Promise<number> => {
  enforcePiStartupNetworkPolicy();
  const io = options.io ?? defaultIo;
  try {
    if (arguments_[0] === "login") {
      return await runLoginCommand(arguments_.slice(1), options, io);
    }
    // SEC-2c: the old extension spelling stays for one canary.
    if (
      (arguments_[0] === "skill" || arguments_[0] === "extension") &&
      arguments_[1] === "digest"
    ) {
      return await runDigestCommand(arguments_.slice(2), io);
    }
    const parsed = parseAgentOptions(arguments_);
    if (parsed.version) {
      const { VERSION } = await import("@earendil-works/pi-coding-agent");
      io.stdout(`maia agent ${VERSION}\n`);
      return 0;
    }
    return await runAgentSession(arguments_, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error.";
    io.stderr(`maia agent: ${message}\n${usage}\n`);
    return 2;
  }
};

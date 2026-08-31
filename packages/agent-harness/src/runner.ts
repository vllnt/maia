import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import {
  createAgentSessionRuntime,
  InteractiveMode,
  runPrintMode,
  SessionManager,
} from "@mariozechner/pi-coding-agent";

import { digestAgentResource } from "./resources.js";
import {
  createMaiaAgentRuntimeFactory,
  type MaiaAgentThinkingLevel,
} from "./runtime.js";

const THINKING_LEVELS = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

type AgentOptions = {
  readonly continueSession: boolean;
  readonly jsonEvents: boolean;
  readonly model?: string;
  readonly noSession: boolean;
  readonly print: boolean;
  readonly prompt?: string;
  readonly thinkingLevel?: MaiaAgentThinkingLevel;
  readonly verbose: boolean;
};

export type AgentHarnessIo = {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
};

export type RunMaiaAgentOptions = {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly io?: AgentHarnessIo;
};

const defaultIo: AgentHarnessIo = {
  stderr: (text) => process.stderr.write(text),
  stdout: (text) => process.stdout.write(text),
};

const usage =
  "Usage: maia agent [--continue] [--model <provider/model>] [--thinking <level>] [--print|--json-events] [--no-session] [--verbose] [--] [prompt]";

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
  jsonEvents: false,
  noSession: false,
  optionsEnded: false,
  print: false,
  promptTokens: [],
  verbose: false,
};

const parseThinkingLevel = (value: string): MaiaAgentThinkingLevel => {
  if (THINKING_LEVELS.has(value)) return value as MaiaAgentThinkingLevel;
  throw new Error(
    "Option '--thinking' must be off, minimal, low, medium, high, or xhigh.",
  );
};

const flagUpdate = (argument: string): Partial<AgentParseState> => {
  if (argument === "--continue") return { continueSession: true };
  if (argument === "--json-events") return { jsonEvents: true, print: true };
  if (argument === "--no-session") return { noSession: true };
  if (argument === "--print") return { print: true };
  if (argument === "--verbose") return { verbose: true };
  throw new Error(`Unknown maia agent option: ${argument}`);
};

const optionUpdate = (
  arguments_: readonly string[],
  argument: string,
): { readonly consumed: number; readonly update: Partial<AgentParseState> } => {
  if (argument === "--model") {
    return {
      consumed: 2,
      update: { model: readOptionValue(arguments_, 0, argument) },
    };
  }
  if (argument === "--thinking") {
    return {
      consumed: 2,
      update: {
        thinkingLevel: parseThinkingLevel(
          readOptionValue(arguments_, 0, argument),
        ),
      },
    };
  }
  return { consumed: 1, update: flagUpdate(argument) };
};

const parseAgentTokens = (
  arguments_: readonly string[],
  state: AgentParseState = initialParseState,
): AgentParseState => {
  const argument = arguments_[0];
  if (argument === undefined) return state;
  if (state.optionsEnded || !argument.startsWith("--")) {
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
  const { consumed, update } = optionUpdate(arguments_, argument);
  return parseAgentTokens(arguments_.slice(consumed), { ...state, ...update });
};

const parseAgentOptions = (arguments_: readonly string[]): AgentOptions => {
  const state = parseAgentTokens(arguments_);
  if (state.continueSession && state.noSession) {
    throw new Error(
      "Options '--continue' and '--no-session' cannot be combined.",
    );
  }
  if (state.print && state.promptTokens.length === 0) {
    throw new Error("Print mode requires a prompt.");
  }
  const { optionsEnded: _, promptTokens, ...options } = state;
  return {
    ...options,
    ...(promptTokens.length === 0 ? {} : { prompt: promptTokens.join(" ") }),
  };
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

const runRuntime = async (
  runtime: Awaited<ReturnType<typeof createAgentSessionRuntime>>,
  options: AgentOptions,
): Promise<number> => {
  try {
    if (options.print) {
      return await runPrintMode(runtime, {
        initialMessage: options.prompt,
        mode: options.jsonEvents ? "json" : "text",
      });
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

const runAgentSession = async (
  arguments_: readonly string[],
  options: RunMaiaAgentOptions,
): Promise<number> => {
  const parsed = parseAgentOptions(arguments_);
  const cwd = resolve(options.cwd ?? process.cwd());
  const environment = options.env ?? process.env;
  const agentDirectory = resolve(
    environment.MAIA_AGENT_HOME ?? join(homedir(), ".maia", "agent"),
  );
  const directory = sessionDirectory(agentDirectory, cwd);
  const sessionManager = createSessionManager(parsed, cwd, directory);
  const runtime = await createAgentSessionRuntime(
    createMaiaAgentRuntimeFactory({
      ...(parsed.model === undefined ? {} : { model: parsed.model }),
      ...(parsed.thinkingLevel === undefined
        ? {}
        : { thinkingLevel: parsed.thinkingLevel }),
      verbose: parsed.verbose,
    }),
    { agentDir: agentDirectory, cwd, sessionManager },
  );
  return runRuntime(runtime, parsed);
};

const runDigestCommand = async (
  arguments_: readonly string[],
  io: AgentHarnessIo,
): Promise<number> => {
  const path = arguments_[0];
  if (path === undefined || arguments_.length !== 1) {
    throw new Error("Usage: maia agent extension digest <path>");
  }
  io.stdout(`${await digestAgentResource(path)}\n`);
  return 0;
};

export const runMaiaAgent = async (
  arguments_: readonly string[],
  options: RunMaiaAgentOptions = {},
): Promise<number> => {
  const io = options.io ?? defaultIo;
  try {
    if (arguments_[0] === "extension" && arguments_[1] === "digest") {
      return await runDigestCommand(arguments_.slice(2), io);
    }
    return await runAgentSession(arguments_, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error.";
    io.stderr(`maia agent: ${message}\n${usage}\n`);
    return 2;
  }
};

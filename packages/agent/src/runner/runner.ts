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
} from "../runtime/index.js";

import {
  type AgentOptions,
  parseAgentOptions,
  withResolvedPrompt,
} from "./options.js";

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

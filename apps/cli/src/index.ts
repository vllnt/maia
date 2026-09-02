import type { LocalNodeStatusResult, ProtocolError } from "@maiaos/sdk";

import {
  argumentsAreBounded,
  CliArgumentError,
  parseArguments,
  type ParsedArguments,
  requireNoArguments,
} from "./command-line/arguments.js";
import type {
  CliDependencies,
  CommandContext,
} from "./command-line/context.js";
import { createHelpResult } from "./command-line/help.js";
import {
  type CliIo,
  reportError,
  writeNodeResult,
  writeSuccess,
} from "./command-line/output.js";
import { runReceiptCommand } from "./command-receipt/command.js";
import { runContextCommand } from "./context/commands.js";
import { runOrchestrationCommand } from "./orchestration/commands.js";
import {
  runExecutionCommand,
  runProjectCommand,
  runWorkspaceCommand,
} from "./project-workspace/commands.js";
import { runProviderCommand } from "./provider/commands.js";
import { runSessionCommand } from "./session/commands.js";
import { runStatusCommand } from "./status/command.js";
import { runTerminalCommand } from "./terminal/commands.js";
import { runTurnCommand } from "./turn/commands.js";

export type { CliDependencies } from "./command-line/context.js";
export type {
  CliErrorOutput,
  CliHelpResult,
  CliIo,
  CliStatusResult,
  CliSuccessOutput,
  CliSuccessResult,
  CliVersionResult,
} from "./command-line/output.js";

const HELP_ALIASES = new Set(["help", "--help", "-h"]);
const VERSION_ALIASES = new Set(["version", "--version", "-v"]);

const createArgumentError = (message: string): ProtocolError => ({
  code: "invalid_argument",
  message,
  retryable: false,
});

const runHelpCommand = (
  rest: readonly string[],
  context: CommandContext,
): Promise<number> => {
  writeSuccess(
    createHelpResult(context.version, rest),
    context.json,
    context.io,
  );
  return Promise.resolve(0);
};

const runVersionCommand = (
  rest: readonly string[],
  context: CommandContext,
): Promise<number> => {
  requireNoArguments(rest, "Version");
  writeSuccess(
    { command: "version", name: "maia", version: context.version },
    context.json,
    context.io,
  );
  return Promise.resolve(0);
};

const runAgentCommand = (
  rest: readonly string[],
  context: CommandContext,
): Promise<number> => {
  if (context.json) {
    throw new CliArgumentError(
      "Global '--json' is not supported by maia agent; use '--json-events' with print mode.",
    );
  }
  const operation = context.dependencies.runAgent;
  if (operation === undefined) {
    throw new CliArgumentError("The Maia agent harness is unavailable.");
  }
  return operation(rest, context.io);
};

const runMonitorCommand = (
  rest: readonly string[],
  context: CommandContext,
): Promise<number> => {
  requireNoArguments(rest, "Monitor");
  return (
    context.dependencies.createMonitorBootstrap?.().then((result) =>
      writeNodeResult(result, context, (value) => ({
        command: "monitor",
        result: value,
      })),
    ) ?? Promise.reject(new Error("No monitor."))
  );
};

const PRODUCT_COMMANDS = {
  agent: runAgentCommand,
  context: runContextCommand,
  execution: runExecutionCommand,
  project: runProjectCommand,
  provider: runProviderCommand,
  receipt: runReceiptCommand,
  run: runOrchestrationCommand,
  session: runSessionCommand,
  terminal: runTerminalCommand,
  turn: runTurnCommand,
  workspace: runWorkspaceCommand,
} as const;

const runCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const [command, ...rest] = tokens;
  if (command === undefined || HELP_ALIASES.has(command))
    return runHelpCommand(rest, context);
  if (VERSION_ALIASES.has(command)) return runVersionCommand(rest, context);
  if (command === "status") {
    requireNoArguments(rest, "Status");
    return runStatusCommand(context);
  }
  if (command === "monitor") return runMonitorCommand(rest, context);
  const product = PRODUCT_COMMANDS[command as keyof typeof PRODUCT_COMMANDS] as
    (typeof PRODUCT_COMMANDS)[keyof typeof PRODUCT_COMMANDS] | undefined;
  if (product !== undefined) return product(rest, context);
  if (command.startsWith("-"))
    throw new CliArgumentError("Command has an unknown option.");
  return Promise.resolve(
    reportError(
      {
        code: "command_not_implemented",
        message: "Command not implemented.",
        retryable: false,
      },
      context,
    ),
  );
};

type CliInvocation = {
  readonly arguments_: readonly string[];
  readonly dependencies: CliDependencies;
  readonly io: CliIo;
  readonly version: string;
};

type ParsedInvocation =
  | { readonly exitCode: number; readonly ok: false }
  | { readonly ok: true; readonly parsed: ParsedArguments };

const parseInvocation = (input: CliInvocation): ParsedInvocation => {
  if (!argumentsAreBounded(input.arguments_)) {
    return {
      exitCode: reportError(
        createArgumentError("Command arguments exceed the limit."),
        { io: input.io, json: input.arguments_.includes("--json") },
      ),
      ok: false,
    };
  }
  const parsed = parseArguments(input.arguments_);
  if (parsed.jsonFlagCount > 1) {
    return {
      exitCode: reportError(
        createArgumentError("Option '--json' may be used only once."),
        { io: input.io, json: true },
      ),
      ok: false,
    };
  }
  return { ok: true, parsed };
};

const executeCli = async (input: CliInvocation): Promise<number> => {
  const invocation = parseInvocation(input);
  if (!invocation.ok) return invocation.exitCode;
  const context = {
    dependencies: input.dependencies,
    io: input.io,
    json: invocation.parsed.json,
    version: input.version,
  };
  try {
    return await runCommand(invocation.parsed.tokens, context);
  } catch (error) {
    return error instanceof CliArgumentError
      ? reportError(createArgumentError(error.message), context)
      : reportError(
          {
            code: "internal_error",
            message: "Maia CLI command failed.",
            retryable: false,
          },
          context,
        );
  }
};

export const makeCli =
  (dependencies: CliDependencies) =>
  (
    arguments_: readonly string[],
    version: string,
    io: CliIo,
  ): Promise<number> =>
    executeCli({
      arguments_,
      dependencies,
      io,
      version,
    });

const readStatus = async (): Promise<LocalNodeStatusResult> => {
  const { readLocalNodeStatus } = await import("./status/client.js");
  return readLocalNodeStatus();
};

const loadProjectWorkspace = () => import("./project-workspace/client.js");
const loadProvider = () => import("./provider/client.js");
const loadOrchestration = () => import("./orchestration/client.js");
const loadSession = () => import("./session/client.js");
const loadTerminal = () => import("./terminal/client.js");
const loadTurn = () => import("./turn/client.js");
const loadStatus = () => import("./status/client.js");
const loadContext = () => import("./context/client.js");

type CompatibleDependencyName<TModule> = {
  [TName in keyof CliDependencies & keyof TModule]: NonNullable<
    CliDependencies[TName]
  > extends TModule[TName]
    ? TModule[TName] extends NonNullable<CliDependencies[TName]>
      ? TName
      : never
    : never;
}[keyof CliDependencies & keyof TModule];

const lazyDependencies = <
  TModule,
  const TNames extends readonly CompatibleDependencyName<TModule>[],
>(
  load: () => Promise<TModule>,
  names: TNames,
): Pick<CliDependencies, TNames[number]> =>
  Object.fromEntries(
    names.map((name) => [
      name,
      (...arguments_: unknown[]) =>
        load().then((module) => {
          const operation = module[name] as (
            ...input: unknown[]
          ) => Promise<unknown>;
          return operation(...arguments_);
        }),
    ]),
  ) as Pick<CliDependencies, TNames[number]>;

const defaultCliDependencies: CliDependencies = {
  runAgent: (arguments_, io) =>
    import("@maiaos/agent-harness").then((module) =>
      module.runMaiaAgent(arguments_, { io }),
    ),
  ...lazyDependencies(loadProjectWorkspace, [
    "attachWorkspaceMembership",
    "attachWorkspaceRepository",
    "configureWorkspaceExecution",
    "createExecutionCheckpoint",
    "createExecutionPlacement",
    "createExecutionWorktree",
    "getReceipt",
    "importExecutionWorktree",
    "listProjects",
    "listReceipts",
    "listWorkspaces",
    "readExecutionCatalog",
    "readExecutionFile",
    "reconcileExecutionWorktree",
    "registerProject",
    "removeExecutionWorktree",
    "runExecutionCommand",
    "selectWorkspace",
    "planExecutionWorktreeRemove",
    "showExecutionCheckpoint",
    "showExecutionPlacement",
    "showExecutionWorktreeStatus",
    "showProject",
    "showWorkspace",
    "showWorkspaceContext",
    "showWorkspaceExecution",
  ]),
  ...lazyDependencies(loadProvider, ["listProviderPools"]),
  ...lazyDependencies(loadOrchestration, [
    "acknowledgeRunDelivery",
    "cancelRunQuestion",
    "checkRunInbox",
    "createRun",
    "listRuns",
    "listTasks",
    "openRunQuestion",
    "replyRunQuestion",
    "settleRunDispatchTerminal",
    "showDispatch",
    "showRun",
    "showTask",
  ]),
  ...lazyDependencies(loadSession, [
    "acknowledgeAttachedSessionDelivery",
    "checkAttachedSessionInbox",
    "applyExecutionRelocation",
    "createSession",
    "listSessionEvents",
    "planExecutionRelocation",
    "reconcileExecutionRelocation",
    "listSessions",
    "sendAttachedSessionMessage",
    "showExecutionRelocation",
    "showSession",
    "startSession",
  ]),
  ...lazyDependencies(loadTerminal, [
    "acquireTerminalController",
    "closeTerminal",
    "createTerminal",
    "listTerminalEvents",
    "listTerminals",
    "readTerminal",
    "releaseTerminalController",
    "requestTerminalController",
    "resizeTerminal",
    "showTerminal",
    "showTerminalControllerRequest",
    "signalTerminal",
    "writeTerminalInput",
  ]),
  ...lazyDependencies(loadTurn, ["interruptTurn", "sendTurn", "showTurn"]),
  ...lazyDependencies(loadContext, [
    "showAttachedCurrentContext",
    "showCurrentContext",
  ]),
  ...lazyDependencies(loadStatus, ["createMonitorBootstrap"]),
  readStatus,
};

export const runCli = makeCli(defaultCliDependencies);

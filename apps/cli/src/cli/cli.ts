import type { ProtocolError } from "@maiaos/sdk";

import {
  argumentsAreBounded,
  CliArgumentError,
  type CliDependencies,
  type CliIo,
  type CommandContext,
  createHelpResult,
  parseArguments,
  type ParsedArguments,
  reportError,
  requireNoArguments,
  writeNodeResult,
  writeSuccess,
} from "../command-line/index.js";
import { runReceiptCommand } from "../command-receipt/index.js";
import type { CliNodeOperations } from "../local-node/index.js";

export type {
  CliDependencies,
  CliErrorOutput,
  CliHelpResult,
  CliIo,
  CliStatusResult,
  CliSuccessOutput,
  CliSuccessResult,
  CliVersionResult,
} from "../command-line/index.js";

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

const runStatus = (
  rest: readonly string[],
  context: CommandContext,
): Promise<number> => {
  requireNoArguments(rest, "Status");
  return import("../status/index.js").then((module) =>
    module.runStatusCommand(context),
  );
};

const PRODUCT_COMMANDS = {
  agent: runAgentCommand,
  connection: (tokens: readonly string[], context: CommandContext) =>
    import("../connection/index.js").then((module) =>
      module.runConnectionCommand(tokens, context),
    ),
  container: (tokens: readonly string[], context: CommandContext) =>
    import("../container/index.js").then((module) =>
      module.runContainerCommand(tokens, context),
    ),
  context: (tokens: readonly string[], context: CommandContext) =>
    import("../context/index.js").then((module) =>
      module.runContextCommand(tokens, context),
    ),
  execution: (tokens: readonly string[], context: CommandContext) =>
    import("../project-workspace/index.js").then((module) =>
      module.runExecutionCommand(tokens, context),
    ),
  hold: (tokens: readonly string[], context: CommandContext) =>
    import("../hold/index.js").then((module) =>
      module.runHoldCommand(tokens, context),
    ),
  integration: (tokens: readonly string[], context: CommandContext) =>
    import("../integration/index.js").then((module) =>
      module.runIntegrationCommand(tokens, context),
    ),
  interaction: (tokens: readonly string[], context: CommandContext) =>
    import("../interaction/index.js").then((module) =>
      module.runInteractionCommand(tokens, context),
    ),
  login: (tokens: readonly string[], context: CommandContext) =>
    import("../login/index.js").then((module) =>
      module.runLoginCommand(tokens, context),
    ),
  mcp: (tokens: readonly string[], context: CommandContext) =>
    import("../mcp/index.js").then((module) =>
      module.runMcpCommand(tokens, context),
    ),
  port: (tokens: readonly string[], context: CommandContext) =>
    import("../port-lease/index.js").then((module) =>
      module.runPortCommand(tokens, context),
    ),
  presentation: (tokens: readonly string[], context: CommandContext) =>
    import("../presentation/index.js").then((module) =>
      module.runPresentationCommand(tokens, context),
    ),
  project: (tokens: readonly string[], context: CommandContext) =>
    import("../project-workspace/index.js").then((module) =>
      module.runProjectCommand(tokens, context),
    ),
  provider: (tokens: readonly string[], context: CommandContext) =>
    import("../provider/index.js").then((module) =>
      module.runProviderCommand(tokens, context),
    ),
  receipt: runReceiptCommand,
  run: (tokens: readonly string[], context: CommandContext) =>
    import("../orchestration/index.js").then((module) =>
      module.runOrchestrationCommand(tokens, context),
    ),
  session: (tokens: readonly string[], context: CommandContext) =>
    import("../session/index.js").then((module) =>
      module.runSessionCommand(tokens, context),
    ),
  terminal: (tokens: readonly string[], context: CommandContext) =>
    import("../terminal/index.js").then((module) =>
      module.runTerminalCommand(tokens, context),
    ),
  turn: (tokens: readonly string[], context: CommandContext) =>
    import("../turn/index.js").then((module) =>
      module.runTurnCommand(tokens, context),
    ),
  workspace: (tokens: readonly string[], context: CommandContext) =>
    import("../project-workspace/index.js").then((module) =>
      module.runWorkspaceCommand(tokens, context),
    ),
} as const;

const runCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const [command, ...rest] = tokens;
  if (command === undefined || HELP_ALIASES.has(command))
    return runHelpCommand(rest, context);
  if (VERSION_ALIASES.has(command)) return runVersionCommand(rest, context);
  if (command === "status") return runStatus(rest, context);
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

export type CliDependencyResolver = (
  profile: string | undefined,
) => CliDependencies;

type CliDependencySource = CliDependencies | CliDependencyResolver;

type CliInvocation = {
  readonly arguments_: readonly string[];
  readonly dependencies: CliDependencySource;
  readonly io: CliIo;
  readonly version: string;
};

type ParsedInvocation =
  | { readonly exitCode: number; readonly ok: false }
  | { readonly ok: true; readonly parsed: ParsedArguments };

// eslint-disable-next-line max-lines-per-function -- Parsing reports bounded failures before dependency loading.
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
  try {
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
  } catch (error) {
    if (!(error instanceof CliArgumentError)) throw error;
    return {
      exitCode: reportError(createArgumentError(error.message), {
        io: input.io,
        json: input.arguments_.includes("--json"),
      }),
      ok: false,
    };
  }
};

const NODE_BACKED_COMMANDS = new Set([
  "connection",
  "container",
  "context",
  "execution",
  "hold",
  "integration",
  "interaction",
  "login",
  "mcp",
  "monitor",
  "port",
  "presentation",
  "project",
  "provider",
  "receipt",
  "run",
  "session",
  "status",
  "terminal",
  "turn",
  "workspace",
]);

const resolveInvocationDependencies = (
  source: CliDependencySource,
  parsed: ParsedArguments,
): CliDependencies => {
  if (parsed.profile !== undefined) {
    const command = parsed.tokens[0];
    if (command === undefined || !NODE_BACKED_COMMANDS.has(command)) {
      throw new CliArgumentError(
        "Option '--profile' is supported only by Node-backed commands.",
      );
    }
    if (typeof source !== "function") {
      throw new CliArgumentError(
        "This CLI dependency binding does not support '--profile'.",
      );
    }
  }
  return typeof source === "function" ? source(parsed.profile) : source;
};

const commandContext = (
  input: CliInvocation,
  parsed: ParsedArguments,
): CommandContext => ({
  dependencies: resolveInvocationDependencies(input.dependencies, parsed),
  io: input.io,
  json: parsed.json,
  ...(parsed.profile === undefined ? {} : { profile: parsed.profile }),
  version: input.version,
});

const executeCli = async (input: CliInvocation): Promise<number> => {
  const invocation = parseInvocation(input);
  if (!invocation.ok) return invocation.exitCode;
  const errorContext = {
    io: input.io,
    json: invocation.parsed.json,
  };
  try {
    return await runCommand(
      invocation.parsed.tokens,
      commandContext(input, invocation.parsed),
    );
  } catch (error) {
    return error instanceof CliArgumentError
      ? reportError(createArgumentError(error.message), errorContext)
      : reportError(
          {
            code: "internal_error",
            message: "Maia CLI command failed.",
            retryable: false,
          },
          errorContext,
        );
  }
};

export const makeCli =
  (dependencies: CliDependencySource) =>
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

const loadProjectWorkspace = () => import("../project-workspace/index.js");
const loadProvider = () => import("../provider/index.js");
const loadOrchestration = () => import("../orchestration/index.js");
const loadSession = () => import("../session/index.js");
const loadTerminal = () => import("../terminal/index.js");
const loadTurn = () => import("../turn/index.js");
const loadStatus = () => import("../status/index.js");
const loadContext = () => import("../context/index.js");
const loadContainer = () => import("../container/index.js");
const loadHold = () => import("../hold/index.js");
const loadInteraction = () => import("../interaction/index.js");
const loadConnection = () => import("../connection/index.js");
const loadIntegration = () => import("../integration/index.js");
const loadPresentation = () => import("../presentation/index.js");
const loadMcp = () => import("../mcp/index.js");
const loadPortLease = () => import("../port-lease/index.js");

/* eslint-disable max-params -- The four inputs are the lazy binding contract. */
const lazyDependencies = <
  TModule,
  const TNames extends readonly (keyof CliDependencies)[],
>(
  load: () => Promise<TModule>,
  makeClient: (
    module: TModule,
    node: CliNodeOperations,
  ) => Pick<CliDependencies, TNames[number]>,
  names: TNames,
  profile: string | undefined,
): Pick<CliDependencies, TNames[number]> =>
  Object.fromEntries(
    names.map((name) => [
      name,
      (...arguments_: unknown[]) =>
        import("../local-node/index.js").then((module) =>
          module.runLazyNodeDependency({
            arguments_,
            loadClient: load,
            makeClient,
            name,
            ...(profile === undefined ? {} : { profile }),
          }),
        ),
    ]),
  ) as Pick<CliDependencies, TNames[number]>;
/* eslint-enable max-params */

// eslint-disable-next-line max-lines-per-function -- The explicit inventory mechanically binds every Node-backed dependency.
const makeDefaultCliDependencies = (
  profile: string | undefined,
): CliDependencies => ({
  runAgent: (arguments_, io) =>
    import("@maiaos/agent").then((module) =>
      module.runMaiaAgent(arguments_, { io }),
    ),
  ...lazyDependencies(
    loadPresentation,
    (module, node) => module.makePresentationClient(node),
    [
      "showPresentationCatalog",
      "showWorkspaceDirectory",
      "showProjectList",
      "showSessionList",
    ],
    profile,
  ),
  ...lazyDependencies(
    loadIntegration,
    (module, node) => module.makeIntegrationClient(node),
    [
      "planCodexIntegration",
      "statusCodexIntegration",
      "applyCodexIntegration",
      "removeCodexIntegration",
      "planClaudeCodeIntegration",
      "statusClaudeCodeIntegration",
      "applyClaudeCodeIntegration",
      "removeClaudeCodeIntegration",
    ],
    profile,
  ),
  ...lazyDependencies(
    loadConnection,
    (module, node) => module.makeConnectionClient(node),
    [
      "createConnection",
      "listConnections",
      "showConnection",
      "showConnectionUsage",
      "setConnectionCapacity",
      "setConnectionState",
      "startConnectionLogin",
    ],
    profile,
  ),
  ...lazyDependencies(
    loadInteraction,
    (module, node) => module.makeInteractionClient(node),
    [
      "createInteraction",
      "listInteractions",
      "showInteraction",
      "respondToInteraction",
      "cancelInteraction",
    ],
    profile,
  ),
  ...lazyDependencies(
    loadContainer,
    (module, node) => module.makeContainerClient(node),
    [
      "listContainers",
      "showContainer",
      "previewContainerCreate",
      "confirmContainerCreate",
      "previewContainerRename",
      "confirmContainerRename",
    ],
    profile,
  ),
  ...lazyDependencies(
    loadHold,
    (module, node) => module.makeHoldClient(node),
    [
      "listHolds",
      "previewHoldPlace",
      "confirmHoldPlace",
      "previewHoldRelease",
      "confirmHoldRelease",
    ],
    profile,
  ),
  ...lazyDependencies(
    () => import("../project-workspace/index.js"),
    (module, node) => module.makeProjectMetadataClient(node),
    [
      "previewProjectCreate",
      "confirmProjectCreate",
      "previewProjectRename",
      "confirmProjectRename",
    ],
    profile,
  ),
  ...lazyDependencies(
    loadProjectWorkspace,
    (module, node) => module.makeProjectWorkspaceClient(node),
    [
      "attachWorkspaceMembership",
      "attachWorkspaceRepository",
      "configureWorkspaceExecution",
      "createExecutionCheckpoint",
      "createExecutionPlacement",
      "createExecutionWorktree",
      "getReceipt",
      "importExecutionWorktree",
      "listProjectContext",
      "listProjects",
      "listReceipts",
      "listWorkspaces",
      "readExecutionCatalog",
      "readExecutionFile",
      "reconcileExecutionWorktree",
      "recordProjectContext",
      "registerProject",
      "removeExecutionWorktree",
      "runExecutionCommand",
      "selectWorkspace",
      "planExecutionWorktreeRemove",
      "showExecutionCheckpoint",
      "showExecutionPlacement",
      "showExecutionWorktreeStatus",
      "showProject",
      "showProjectContext",
      "showWorkspace",
      "showWorkspaceContext",
      "showWorkspaceExecution",
    ],
    profile,
  ),
  ...lazyDependencies(
    loadProvider,
    (module, node) => module.makeProviderClient(node),
    ["listProviderPools"],
    profile,
  ),
  ...lazyDependencies(
    loadOrchestration,
    (module, node) => module.makeOrchestrationClient(node),
    [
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
    ],
    profile,
  ),
  ...lazyDependencies(
    loadSession,
    (module, node) => module.makeSessionClient(node),
    [
      "acknowledgeAttachedSessionDelivery",
      "checkAttachedSessionInbox",
      "applyExecutionRelocation",
      "confirmAgentPermission",
      "previewAgentPermission",
      "createSession",
      "listSessionEvents",
      "planExecutionRelocation",
      "reconcileExecutionRelocation",
      "listSessions",
      "observeSessions",
      "resumeSession",
      "sendAttachedSessionMessage",
      "showExecutionRelocation",
      "showSession",
      "startSession",
      "stopSession",
    ],
    profile,
  ),
  ...lazyDependencies(
    loadTerminal,
    (module, node) => module.makeTerminalClient(node),
    [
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
    ],
    profile,
  ),
  ...lazyDependencies(
    loadTurn,
    (module, node) => module.makeTurnClient(node),
    ["interruptTurn", "sendTurn", "showTurn", "waitTurns"],
    profile,
  ),
  ...lazyDependencies(
    loadContext,
    (module, node) => module.makeContextClient(node),
    ["showAttachedCurrentContext", "showCurrentContext"],
    profile,
  ),
  ...lazyDependencies(
    loadPortLease,
    (module, node) => module.makePortLeaseClient(node),
    [
      "acquirePortLease",
      "listPortLeases",
      "releasePortLease",
      "renewPortLease",
    ],
    profile,
  ),
  ...lazyDependencies(
    loadMcp,
    (module, node) => module.makeMcpClient(node),
    ["serveMcp"],
    profile,
  ),
  ...lazyDependencies(
    loadStatus,
    (module, node) => module.makeStatusClient(node),
    ["createMonitorBootstrap", "readStatus"],
    profile,
  ),
});

export const runCli = makeCli(makeDefaultCliDependencies);

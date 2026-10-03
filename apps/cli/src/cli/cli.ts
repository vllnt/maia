import type { ProtocolError } from "@maiaos/sdk";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

import {
  argumentsAreBounded,
  CliArgumentError,
  type CliDependencies,
  type CliIo,
  type CommandContext,
  type CommandEffect,
  parseArguments,
  type ParsedArguments,
  reportError,
  requireNoArguments,
  takeGlobalOption,
  writeNodeResult,
  writeSuccess,
} from "../command-line/index.js";
import { runReceiptCommand } from "../command-receipt/index.js";
import type {
  CliNodeBinding,
  CliNodeConnector,
  CliNodeOperations,
} from "../local-node/index.js";

export type {
  CliDependencies,
  CliErrorOutput,
  CliIo,
  CliStatusResult,
  CliSuccessOutput,
  CliSuccessResult,
  CliVersionResult,
} from "../command-line/index.js";
export type { CliHelpResult } from "../command-tree/index.js";

const VERSION_ALIASES = new Set(["version", "--version", "-v"]);

const createArgumentError = (message: string): ProtocolError => ({
  code: "invalid_argument",
  message,
  retryable: false,
});

type CliCommand = (
  tokens: readonly string[],
  context: CommandContext,
) => CommandEffect;

/** A command that needs none of the CLI's services. */
type PlainCommand = (
  tokens: readonly string[],
  context: CommandContext,
) => Effect.Effect<number, CliArgumentError>;

const runVersionCommand: PlainCommand = (rest, context) =>
  Effect.sync(() => {
    requireNoArguments(rest, "Version");
    writeSuccess(
      { command: "version", name: "maia", version: context.version },
      context.json,
      context.io,
    );
    return 0;
  });

const runAgentCommand: CliCommand = (rest, context) => {
  if (context.json) {
    return Effect.fail(
      new CliArgumentError(
        "Global '--json' is not supported by maia agent; use '--json-events' with print mode.",
      ),
    );
  }
  const operation = context.dependencies.runAgent;
  if (operation === undefined) {
    return Effect.fail(
      new CliArgumentError("The Maia agent harness is unavailable."),
    );
  }
  return Effect.orDie(operation(rest, context.io));
};

const runMonitorCommand: CliCommand = (rest, context) => {
  requireNoArguments(rest, "Monitor");
  const create = context.dependencies.createMonitorBootstrap;
  return create === undefined
    ? Effect.die(new Error("No monitor."))
    : Effect.map(create(), (result) =>
        writeNodeResult(result, context, (value) => ({
          command: "monitor",
          result: value,
        })),
      );
};

/** A command whose module loads when the command runs. */
const lazyCommand =
  <TModule>(
    load: () => Promise<TModule>,
    command: (module: TModule) => CliCommand,
  ): CliCommand =>
  (tokens, context) =>
    Effect.promise(load).pipe(
      Effect.flatMap((module) => command(module)(tokens, context)),
    );

const runStatus: CliCommand = (rest, context) => {
  requireNoArguments(rest, "Status");
  return lazyCommand(
    () => import("../status/index.js"),
    (module) => () => module.runStatusCommand(context),
  )(rest, context);
};

const approvalCommand = (verb: "answer" | "approvals" | "approve" | "deny") =>
  lazyCommand(
    () => import("../approval/index.js"),
    (module) => module.runApprovalCommand(verb),
  );

const PRODUCT_COMMANDS = {
  agent: runAgentCommand,
  answer: approvalCommand("answer"),
  approvals: approvalCommand("approvals"),
  approve: approvalCommand("approve"),
  connection: lazyCommand(
    () => import("../connection/index.js"),
    (module) => module.runConnectionCommand,
  ),
  container: lazyCommand(
    () => import("../container/index.js"),
    (module) => module.runContainerCommand,
  ),
  context: lazyCommand(
    () => import("../context/index.js"),
    (module) => module.runContextCommand,
  ),
  deny: approvalCommand("deny"),
  execution: lazyCommand(
    () => import("../project-workspace/index.js"),
    (module) => module.runExecutionCommand,
  ),
  hold: lazyCommand(
    () => import("../hold/index.js"),
    (module) => module.runHoldCommand,
  ),
  import: lazyCommand(
    () => import("../import/index.js"),
    (module) => module.runImportCommand,
  ),
  integration: lazyCommand(
    () => import("../integration/index.js"),
    (module) => module.runIntegrationCommand,
  ),
  interaction: lazyCommand(
    () => import("../interaction/index.js"),
    (module) => module.runInteractionCommand,
  ),
  login: lazyCommand(
    () => import("../login/index.js"),
    (module) => module.runLoginCommand,
  ),
  mcp: lazyCommand(
    () => import("../mcp/index.js"),
    (module) => module.runMcpCommand,
  ),
  node: lazyCommand(
    () => import("../remote-node/index.js"),
    (module) => module.runNodeCommand,
  ),
  port: lazyCommand(
    () => import("../port-lease/index.js"),
    (module) => module.runPortCommand,
  ),
  presentation: lazyCommand(
    () => import("../presentation/index.js"),
    (module) => module.runPresentationCommand,
  ),
  project: lazyCommand(
    () => import("../project-workspace/index.js"),
    (module) => module.runProjectCommand,
  ),
  provider: lazyCommand(
    () => import("../provider/index.js"),
    (module) => module.runProviderCommand,
  ),
  receipt: runReceiptCommand,
  run: ((tokens, context) =>
    tokens[0] === "ledger"
      ? lazyCommand(
          () => import("../run-ledger/index.js"),
          (module) => module.runLedgerCommand,
        )(tokens.slice(1), context)
      : lazyCommand(
          () => import("../orchestration/index.js"),
          (module) => module.runOrchestrationCommand,
        )(tokens, context)) satisfies CliCommand,
  session: lazyCommand(
    () => import("../session/index.js"),
    (module) => module.runSessionCommand,
  ),
  setup: lazyCommand(
    () => import("../connection/index.js"),
    (module) => module.runSetupCommand,
  ),
  terminal: lazyCommand(
    () => import("../terminal/index.js"),
    (module) => module.runTerminalCommand,
  ),
  turn: lazyCommand(
    () => import("../turn/index.js"),
    (module) => module.runTurnCommand,
  ),
  workspace: lazyCommand(
    () => import("../project-workspace/index.js"),
    (module) => module.runWorkspaceCommand,
  ),
} as const;

/** Every root command this CLI dispatches; `recovery` and `agent` also start in the bootstrap. */
export const CLI_COMMAND_NAMES: readonly string[] = [
  "help",
  "monitor",
  "recovery",
  "status",
  "version",
  ...Object.keys(PRODUCT_COMMANDS),
];

/**
 * Runs a command with the CLI's services, which load with the first such
 * command: `help` and `--version` never load them.
 */
const withCliServices = (
  command: CommandEffect,
): Effect.Effect<number, CliArgumentError> =>
  Effect.promise(() => import("./services.js")).pipe(
    Effect.flatMap((services) => services.provideCliServices(command)),
  );

const runCommand: PlainCommand = (tokens, context) => {
  const [command = "", ...rest] = tokens;
  if (VERSION_ALIASES.has(command)) return runVersionCommand(rest, context);
  if (command === "status") return withCliServices(runStatus(rest, context));
  if (command === "monitor")
    return withCliServices(runMonitorCommand(rest, context));
  const product = PRODUCT_COMMANDS[command as keyof typeof PRODUCT_COMMANDS] as
    (typeof PRODUCT_COMMANDS)[keyof typeof PRODUCT_COMMANDS] | undefined;
  if (product !== undefined) return withCliServices(product(rest, context));
  if (command.startsWith("-"))
    return Effect.fail(new CliArgumentError("Command has an unknown option."));
  return Effect.sync(() =>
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

/** The registered remote Node `--node` names, and the invocation's scope for its bridge. */
export type CliRemoteNode = {
  readonly name: string;
  readonly scope: Scope.Scope;
};

export type CliDependencyResolver = (
  profile: string | undefined,
  remote?: CliRemoteNode,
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
  "answer",
  "approvals",
  "approve",
  "connection",
  "container",
  "context",
  "deny",
  "execution",
  "hold",
  "import",
  "integration",
  "interaction",
  "login",
  "mcp",
  "monitor",
  "node",
  "port",
  "presentation",
  "project",
  "provider",
  "receipt",
  "run",
  "session",
  "setup",
  "status",
  "terminal",
  "turn",
  "workspace",
]);

/** `--node` reaches another Node's own commands; `maia node` manages this Node's registry. */
const requireRemoteCommand = (parsed: ParsedArguments): void => {
  const command = parsed.tokens[0];
  if (command === "node")
    throw new CliArgumentError(
      "Option '--node' does not apply to maia node, which manages this Node's registry.",
    );
  if (command === undefined || !NODE_BACKED_COMMANDS.has(command))
    throw new CliArgumentError(
      "Option '--node' is supported only by Node-backed commands.",
    );
};

const resolveInvocationDependencies = (
  source: CliDependencySource,
  parsed: ParsedArguments,
  scope?: Scope.Scope,
): CliDependencies => {
  if (parsed.node !== undefined) requireRemoteCommand(parsed);
  if (parsed.profile !== undefined || parsed.node !== undefined) {
    const command = parsed.tokens[0];
    if (command === undefined || !NODE_BACKED_COMMANDS.has(command)) {
      throw new CliArgumentError(
        "Option '--profile' is supported only by Node-backed commands.",
      );
    }
    if (typeof source !== "function") {
      throw new CliArgumentError(
        "This CLI dependency binding does not support '--profile' or '--node'.",
      );
    }
  }
  if (typeof source !== "function") return source;
  return parsed.node === undefined || scope === undefined
    ? source(parsed.profile)
    : source(parsed.profile, { name: parsed.node, scope });
};

const commandContext = (
  input: CliInvocation,
  parsed: ParsedArguments,
  scope?: Scope.Scope,
): CommandContext => ({
  dependencies: resolveInvocationDependencies(
    input.dependencies,
    parsed,
    scope,
  ),
  io: input.io,
  json: parsed.json,
  ...(parsed.node === undefined ? {} : { node: parsed.node }),
  ...(parsed.profile === undefined ? {} : { profile: parsed.profile }),
  version: input.version,
});

type ErrorContext = { readonly io: CliIo; readonly json: boolean };

const loadCommandTree = () => import("../command-tree/index.js");

/**
 * A usage error reports invalid_argument (exit 64) with the nearest
 * command's usage; anything else, internal_error (70).
 */
const reportFailure = (
  error: unknown,
  context: ErrorContext,
  tokens: readonly string[],
): Effect.Effect<number> =>
  error instanceof CliArgumentError
    ? Effect.map(Effect.promise(loadCommandTree), (tree) =>
        reportError(createArgumentError(error.message), {
          ...context,
          usage: tree.usageHint(tokens),
        }),
      )
    : Effect.sync(() =>
        reportError(
          {
            code: "internal_error",
            message: "Maia CLI command failed.",
            retryable: false,
          },
          context,
        ),
      );

/** Reports a failed invocation; a thrown CliArgumentError is a usage error. */
const reportFailures = (
  effect: Effect.Effect<number, CliArgumentError>,
  context: ErrorContext,
  tokens: readonly string[],
): Effect.Effect<number> =>
  effect.pipe(
    Effect.catchDefect((defect) =>
      defect instanceof CliArgumentError
        ? Effect.fail(defect)
        : Effect.die(defect),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : reportFailure(Cause.squash(cause), context, tokens),
    ),
  );

/**
 * `--profile` after the command path is the global option unless that
 * command takes its own `--profile`; `maia agent` reads its own arguments.
 */
const resolveTrailingProfile = (
  parsed: ParsedArguments,
): Effect.Effect<ParsedArguments> => {
  const end = parsed.tokens.indexOf("--");
  const head = end === -1 ? parsed.tokens : parsed.tokens.slice(0, end);
  if (parsed.tokens[0] === "agent" || !head.includes("--profile"))
    return Effect.succeed(parsed);
  return Effect.map(Effect.promise(loadCommandTree), (tree) => {
    const { node } = tree.findNode(parsed.tokens);
    const owned = node.forms.some((form) =>
      tree
        .parseUsage(form.usage)
        .args.some((argument) => argument.name === "--profile"),
    );
    if (owned) return parsed;
    const taken = takeGlobalOption(parsed.tokens, "--profile", parsed.profile);
    return {
      ...parsed,
      ...(taken.value === undefined ? {} : { profile: taken.value }),
      tokens: taken.tokens,
    };
  });
};

const isHelpInvocation = (parsed: ParsedArguments): boolean =>
  parsed.help || parsed.tokens[0] === undefined || parsed.tokens[0] === "help";

/**
 * Help for the root or one command: `help <path>` names the whole path;
 * `<path> --help` may keep a leaf's arguments. Help never reaches a Node.
 */
const runHelp = (
  input: CliInvocation,
  parsed: ParsedArguments,
): Effect.Effect<number> =>
  Effect.map(Effect.promise(loadCommandTree), (tree) => {
    const strict = parsed.tokens[0] === "help";
    const path = strict ? parsed.tokens.slice(1) : parsed.tokens;
    const { consumed, node } = tree.findNode(path);
    if (consumed < path.length && (strict || node.forms.length === 0))
      throw new CliArgumentError("Help does not include that command.");
    if (parsed.json) {
      writeSuccess(
        node.path.length === 0
          ? tree.createHelpTree(input.version)
          : tree.createNodeHelp(input.version, node),
        true,
        input.io,
      );
    } else {
      input.io.stdout(
        node.path.length === 0
          ? tree.formatRootHelp(input.version)
          : tree.formatNodeHelp(node),
      );
    }
    return 0;
  });

const runParsed = (
  input: CliInvocation,
  parsed: ParsedArguments,
): Effect.Effect<number, CliArgumentError> => {
  if (isHelpInvocation(parsed)) return runHelp(input, parsed);
  const run = (scope?: Scope.Scope) =>
    Effect.suspend(() =>
      runCommand(parsed.tokens, commandContext(input, parsed, scope)),
    );
  return parsed.node === undefined
    ? run()
    : Effect.scoped(Effect.flatMap(Effect.scope, run));
};

const executeCli = (input: CliInvocation): Effect.Effect<number> =>
  Effect.suspend(() => {
    const invocation = parseInvocation(input);
    if (!invocation.ok) return Effect.succeed(invocation.exitCode);
    const { parsed } = invocation;
    return reportFailures(
      Effect.flatMap(resolveTrailingProfile(parsed), (resolved) =>
        runParsed(input, resolved),
      ),
      { io: input.io, json: parsed.json },
      parsed.tokens,
    );
  });

/** The CLI over a dependency binding: one Effect per invocation, failing never. */
export const makeCli =
  (dependencies: CliDependencySource) =>
  (
    arguments_: readonly string[],
    version: string,
    io: CliIo,
  ): Effect.Effect<number> =>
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
const loadImport = () => import("../import/index.js");
const loadInteraction = () => import("../interaction/index.js");
const loadConnection = () => import("../connection/index.js");
const loadIntegration = () => import("../integration/index.js");
const loadPresentation = () => import("../presentation/index.js");
const loadMcp = () => import("../mcp/index.js");
const loadPortLease = () => import("../port-lease/index.js");
const loadApproval = () => import("../approval/index.js");
const loadRemoteNode = () => import("../remote-node/index.js");
const loadRunLedger = () => import("../run-ledger/index.js");
const loadProjectGuard = () => import("../project-guard/index.js");

const lazyDependencies = <
  TModule,
  const TNames extends readonly (keyof CliDependencies)[],
>(
  load: () => Promise<TModule>,
  makeClient: (
    module: TModule,
    node: CliNodeOperations,
  ) => Pick<CliDependencies, TNames[number]>,
  binding: CliNodeBinding & { readonly names: TNames },
): Pick<CliDependencies, TNames[number]> =>
  Object.fromEntries(
    binding.names.map((name) => [
      name,
      (...arguments_: unknown[]) =>
        Effect.promise(() => import("../local-node/index.js")).pipe(
          Effect.flatMap((module) =>
            module.runLazyNodeDependency({
              arguments_,
              binding,
              loadClient: load,
              makeClient,
              name,
            }),
          ),
        ),
    ]),
  ) as Pick<CliDependencies, TNames[number]>;

// eslint-disable-next-line max-lines-per-function -- The explicit inventory mechanically binds every Node-backed dependency.
const makeDefaultCliDependencies = (
  binding: CliNodeBinding,
): CliDependencies => ({
  runAgent: (arguments_, io) =>
    Effect.tryPromise({
      catch: (error) => error,
      try: () =>
        import("@maiaos/agent").then((module) =>
          module.runMaiaAgent(arguments_, { io }),
        ),
    }),
  ...lazyDependencies(
    loadPresentation,
    (module, node) => module.makePresentationClient(node),
    {
      ...binding,
      names: [
        "showPresentationCatalog",
        "showWorkspaceDirectory",
        "showProjectList",
        "showSessionList",
      ],
    },
  ),
  ...lazyDependencies(
    loadIntegration,
    (module, node) => module.makeIntegrationClient(node),
    {
      ...binding,
      names: [
        "planCodexIntegration",
        "statusCodexIntegration",
        "applyCodexIntegration",
        "removeCodexIntegration",
        "planClaudeCodeIntegration",
        "statusClaudeCodeIntegration",
        "applyClaudeCodeIntegration",
        "removeClaudeCodeIntegration",
      ],
    },
  ),
  ...lazyDependencies(
    loadConnection,
    (module, node) => module.makeConnectionClient(node),
    {
      ...binding,
      names: [
        "createConnection",
        "createGatewayConnection",
        "listConnections",
        "listConnectionModels",
        "showConnection",
        "showConnectionUsage",
        "setConnectionCapacity",
        "setConnectionState",
        "startConnectionLogin",
        "detectConnections",
        "previewSystemConnections",
        "confirmSystemConnections",
      ],
    },
  ),
  ...lazyDependencies(
    loadInteraction,
    (module, node) => module.makeInteractionClient(node),
    {
      ...binding,
      names: [
        "createInteraction",
        "listInteractions",
        "showInteraction",
        "respondToInteraction",
        "cancelInteraction",
      ],
    },
  ),
  ...lazyDependencies(
    loadContainer,
    (module, node) => module.makeContainerClient(node),
    {
      ...binding,
      names: [
        "listContainers",
        "showContainer",
        "previewContainerCreate",
        "confirmContainerCreate",
        "previewContainerRename",
        "confirmContainerRename",
      ],
    },
  ),
  ...lazyDependencies(
    loadImport,
    (module, node) => module.makeDiscoveryClient(node),
    {
      ...binding,
      names: [
        "listDiscoveredSessions",
        "readSessionHistory",
        "previewSessionAdopt",
        "confirmSessionAdopt",
      ],
    },
  ),
  ...lazyDependencies(loadHold, (module, node) => module.makeHoldClient(node), {
    ...binding,
    names: [
      "listHolds",
      "previewHoldPlace",
      "confirmHoldPlace",
      "previewHoldRelease",
      "confirmHoldRelease",
    ],
  }),
  ...lazyDependencies(
    () => import("../project-workspace/index.js"),
    (module, node) => module.makeProjectMetadataClient(node),
    {
      ...binding,
      names: [
        "previewProjectCreate",
        "confirmProjectCreate",
        "previewProjectRename",
        "confirmProjectRename",
      ],
    },
  ),
  ...lazyDependencies(
    loadProjectWorkspace,
    (module, node) => module.makeProjectWorkspaceClient(node),
    {
      ...binding,
      names: [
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
    },
  ),
  ...lazyDependencies(
    loadProvider,
    (module, node) => module.makeProviderClient(node),
    { ...binding, names: ["listProviderPools"] },
  ),
  ...lazyDependencies(
    loadOrchestration,
    (module, node) => module.makeOrchestrationClient(node),
    {
      ...binding,
      names: [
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
    },
  ),
  ...lazyDependencies(
    loadSession,
    (module, node) => module.makeSessionClient(node),
    {
      ...binding,
      names: [
        "acknowledgeAttachedSessionDelivery",
        "archiveSession",
        "awaitSessionRunning",
        "attachSession",
        "checkAttachedSessionInbox",
        "applyExecutionRelocation",
        "confirmAgentPermission",
        "previewAgentPermission",
        "createSession",
        "diffSession",
        "listSessionEvents",
        "planExecutionRelocation",
        "reconcileExecutionRelocation",
        "listSessions",
        "observeSessions",
        "planSessions",
        "resumeSession",
        "runSessions",
        "sendAttachedSessionMessage",
        "showExecutionRelocation",
        "showSession",
        "startSession",
        "stopSession",
      ],
    },
  ),
  ...lazyDependencies(
    loadTerminal,
    (module, node) => module.makeTerminalClient(node),
    {
      ...binding,
      names: [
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
    },
  ),
  ...lazyDependencies(loadTurn, (module, node) => module.makeTurnClient(node), {
    ...binding,
    names: ["interruptTurn", "sendTurn", "showTurn", "waitTurns"],
  }),
  ...lazyDependencies(
    loadContext,
    (module, node) => module.makeContextClient(node),
    { ...binding, names: ["showAttachedCurrentContext", "showCurrentContext"] },
  ),
  ...lazyDependencies(
    loadApproval,
    (module, node) => module.makeApprovalClient(node),
    {
      ...binding,
      names: ["listApprovals", "respondToApproval", "showApproval"],
    },
  ),
  ...lazyDependencies(
    loadPortLease,
    (module, node) => module.makePortLeaseClient(node),
    {
      ...binding,
      names: [
        "acquirePortLease",
        "listPortLeases",
        "releasePortLease",
        "renewPortLease",
      ],
    },
  ),
  ...lazyDependencies(
    loadRunLedger,
    (module, node) => module.makeRunLedgerClient(node),
    {
      ...binding,
      names: [
        "createRunLedger",
        "dispatchRunLedgerTask",
        "listRunLedgerTasks",
        "listRunLedgers",
        "settleRunLedgerTask",
        "showRunLedgerTask",
      ],
    },
  ),
  ...lazyDependencies(
    loadProjectGuard,
    (module, node) => module.makeProjectGuardClient(node),
    {
      ...binding,
      names: ["confirmProjectGuard", "previewProjectGuard", "showProjectGuard"],
    },
  ),
  ...lazyDependencies(
    loadRemoteNode,
    (module, node) => module.makeRemoteNodeClient(node),
    {
      ...binding,
      names: [
        "confirmRemoteNodeInstall",
        "confirmRemoteNodeRemove",
        "listRemoteNodes",
        "previewRemoteNodeInstall",
        "previewRemoteNodeRemove",
      ],
    },
  ),
  ...lazyDependencies(loadMcp, (module, node) => module.makeMcpClient(node), {
    ...binding,
    names: ["serveMcp"],
  }),
  ...lazyDependencies(
    loadStatus,
    (module, node) => module.makeStatusClient(node),
    { ...binding, names: ["createMonitorBootstrap", "readStatus"] },
  ),
});

/**
 * The default dependencies, each loading its command module on first use. A
 * connector replaces the SDK's Node discovery; tests use one to reach a
 * scripted Node.
 */
/** A connector to `remote`, loaded with its first request; one bridge per invocation. */
const remoteConnector = (
  remote: CliRemoteNode,
  local: CliNodeConnector | undefined,
): CliNodeConnector => {
  const cache: { connector?: CliNodeConnector } = {};
  return (options) =>
    Effect.promise(loadRemoteNode).pipe(
      Effect.flatMap((module) => {
        cache.connector ??= module.makeRemoteNodeConnector({
          ...(local === undefined ? {} : { local }),
          name: remote.name,
          scope: remote.scope,
        });
        return cache.connector(options);
      }),
    );
};

/** The vendor sign-in runs on the remote host (`ssh -t`), never here. */
const remoteSignIn =
  (
    remote: CliRemoteNode,
    binding: CliNodeBinding,
  ): NonNullable<CliDependencies["runVendorLogin"]> =>
  (connection) =>
    Effect.promise(loadRemoteNode).pipe(
      Effect.flatMap((module) =>
        module.remoteVendorLogin({ ...binding, name: remote.name })(connection),
      ),
    );

export const makeCliDependencies =
  (connector?: CliNodeConnector): CliDependencyResolver =>
  (profile, remote) => {
    const binding = {
      ...(connector === undefined ? {} : { connector }),
      ...(profile === undefined ? {} : { profile }),
    };
    return remote === undefined
      ? makeDefaultCliDependencies(binding)
      : {
          ...makeDefaultCliDependencies({
            ...binding,
            connector: remoteConnector(remote, connector),
            remote: true,
          }),
          runVendorLogin: remoteSignIn(remote, binding),
        };
  };

export const runCli = makeCli(makeCliDependencies());

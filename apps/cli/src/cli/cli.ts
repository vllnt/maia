import type { ProtocolError } from "@maiaos/sdk";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as References from "effect/References";
import type * as Scope from "effect/Scope";

import {
  argumentLimitBreach,
  CliArgumentError,
  type CliDependencies,
  type CliIo,
  CliRefusalError,
  type CliServices,
  colorOn,
  type CommandContext,
  type CommandEffect,
  LOCAL_NODE,
  parseArguments,
  type ParsedArguments,
  readGlobalValue,
  reportError,
  writeSuccess,
} from "../command-line/index.js";
import {
  createHelpTree,
  createNodeHelp,
  currentOptionSpellings,
  findNode,
  formatNodeHelp,
  formatRootHelp,
  isNodeBacked,
  type LeafGate,
  type LeafRunner,
  REFERENCE_USAGE,
  type TreeNode,
  unknownPathMessage,
  usageHint,
} from "../command-tree/index.js";
import type {
  CliNodeBinding,
  CliNodeConnector,
  CliNodeOperations,
} from "../local-node/index.js";
import type { PairedNodeCliDependencies } from "../paired-node/index.js";
import type { SshLayer } from "../remote-node/index.js";

import type { EnvironmentOptions } from "./environment.js";
import type { ConfiguredLogLevel } from "./log-level.js";

export type {
  CliDependencies,
  CliErrorOutput,
  CliIo,
  CliSuccessOutput,
  CliSuccessResult,
} from "../command-line/index.js";
export type { CliHelpResult, CliVersionResult } from "../command-tree/index.js";
export type { CliStatusResult } from "../status/index.js";

const createArgumentError = (message: string): ProtocolError => ({
  code: "invalid_argument",
  message,
  retryable: false,
});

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

/** Where a Node-backed command finds its `log.level`; a CLI without one keeps the default level. */
type LogLevelSource = (
  profile: string | undefined,
) => Effect.Effect<ConfiguredLogLevel>;

type CliInvocation = {
  readonly arguments_: readonly string[];
  readonly dependencies: CliDependencySource;
  readonly io: CliIo;
  readonly logLevel?: LogLevelSource;
  readonly version: string;
};

type ParsedInvocation =
  | { readonly exitCode: number; readonly ok: false }
  | { readonly ok: true; readonly parsed: ParsedArguments };

const invalidInvocation = (
  message: string,
  output: {
    readonly hint?: string;
    readonly io: CliIo;
    readonly json: boolean;
  },
): ParsedInvocation => ({
  exitCode: reportError(createArgumentError(message), output),
  ok: false,
});

const parseInvocation = (input: CliInvocation): ParsedInvocation => {
  const output = { io: input.io, json: input.arguments_.includes("--json") };
  const breach = argumentLimitBreach(input.arguments_);
  if (breach !== undefined)
    return invalidInvocation(breach.message, { ...output, hint: breach.hint });
  try {
    const parsed = parseArguments(input.arguments_);
    return parsed.jsonFlagCount > 1
      ? invalidInvocation("Option '--json' may be used only once.", {
          io: input.io,
          json: true,
        })
      : { ok: true, parsed };
  } catch (error) {
    if (!(error instanceof CliArgumentError)) throw error;
    return invalidInvocation(error.message, output);
  }
};

/** A command no variable applies to: a local command not marked `node: true`, such as `help`, `version` or `agent`, reads its own input. */
const NO_ENVIRONMENT: EnvironmentOptions = {};

/** The environment's stand-ins, loaded for a Node-backed command: every command that is not local, and a local one marked `node: true`. */
const readEnvironment = (leaf: TreeNode): Effect.Effect<EnvironmentOptions> =>
  isNodeBacked(leaf)
    ? Effect.flatMap(
        Effect.promise(() => import("./environment.js")),
        (module) => module.environmentOptions,
      )
    : Effect.succeed(NO_ENVIRONMENT);

/**
 * Runs a Node-backed command at the `log.level` of the profile's
 * `config.toml`. An invalid file ends the run with configuration_invalid
 * (exit 70) before the command starts. Without a source, the program keeps
 * the default level.
 */
const atConfiguredLogLevel = (
  source: Effect.Effect<ConfiguredLogLevel> | undefined,
  context: ErrorContext,
  program: Effect.Effect<number, CliArgumentError>,
): Effect.Effect<number, CliArgumentError> =>
  source === undefined
    ? program
    : source.pipe(
        Effect.flatMap((configured) =>
          configured.ok
            ? Effect.provideService(
                program,
                References.MinimumLogLevel,
                configured.level,
              )
            : Effect.sync(() =>
                reportError(
                  {
                    code: "configuration_invalid",
                    message: configured.message,
                    retryable: false,
                  },
                  context,
                ),
              ),
        ),
      );

const fromEnvironment = (
  option: "--node" | "--profile",
  value: string | undefined,
): string | undefined =>
  value === undefined || value === ""
    ? undefined
    : readGlobalValue(option, value);

/**
 * Refuses a global option the leaf does not take. A local command that
 * reaches no Node ignores `--profile`, so one prefix serves every call;
 * `maia agent` refuses it, because its own arguments may carry a
 * `--profile` of their own.
 */
const checkGlobalOptions = (
  parsed: ParsedArguments,
  leaf: TreeNode,
  remote: boolean,
): void => {
  if (parsed.node !== undefined && !remote)
    throw new CliArgumentError(
      leaf.remote === false
        ? `Option '--node' does not apply to 'maia ${leaf.path.join(" ")}', which manages this machine's Nodes.`
        : "Option '--node' is supported only by Node-backed commands.",
    );
  if (parsed.profile !== undefined && leaf.path[0] === "agent")
    throw new CliArgumentError(
      "Option '--profile' does not apply to 'maia agent'; pass the agent's own options after 'agent'.",
    );
  if (parsed.json && leaf.json === false)
    throw new CliArgumentError(
      `'maia ${leaf.path.join(" ")}' does not take the global '--json'; ${
        leaf.forms.some((form) => form.usage.includes("--json-events"))
          ? "use '--json-events' with print mode"
          : "omit it"
      }.`,
    );
};

/** `MAIA_NO_INPUT` set to anything but empty or `0` forbids prompts. */
const noInputFrom = (value: string | undefined): boolean =>
  value !== undefined && value !== "" && value !== "0";

/** Applies the environment, then checks the leaf takes the options it got. */
const resolveOptions = (
  parsed: ParsedArguments,
  leaf: TreeNode,
  environment: EnvironmentOptions,
): ParsedArguments => {
  const nodeBacked = isNodeBacked(leaf);
  const remote = nodeBacked && leaf.remote !== false;
  const node =
    parsed.node ??
    (remote ? fromEnvironment("--node", environment.node) : undefined);
  const profile = nodeBacked
    ? (parsed.profile ?? fromEnvironment("--profile", environment.profile))
    : undefined;
  const noInput = parsed.noInput || noInputFrom(environment.noInput);
  const { profile: _given, ...options } = parsed;
  return {
    ...options,
    noInput,
    ...(node === undefined ? {} : { node }),
    ...(profile === undefined ? {} : { profile }),
  };
};

/** The remote Node `--node` names; `local` names this machine's own Node. */
const remoteName = (parsed: ParsedArguments): string | undefined =>
  parsed.node === LOCAL_NODE ? undefined : parsed.node;

const resolveInvocationDependencies = (
  source: CliDependencySource,
  parsed: ParsedArguments,
  scope?: Scope.Scope,
): CliDependencies => {
  const name = remoteName(parsed);
  if (typeof source !== "function") {
    if (parsed.profile !== undefined || name !== undefined)
      throw new CliArgumentError(
        "This CLI dependency binding does not support '--profile' or '--node'.",
      );
    return source;
  }
  return name === undefined || scope === undefined
    ? source(parsed.profile)
    : source(parsed.profile, { name, scope });
};

/** How a command reaches each registered remote Node, for the commands that address every Node. */
const nodeBinder = (
  source: CliDependencySource,
  profile: string | undefined,
  scope: Scope.Scope | undefined,
): Pick<CommandContext, "bindNode"> =>
  typeof source === "function" && scope !== undefined
    ? {
        bindNode: (name) =>
          name === LOCAL_NODE
            ? source(profile)
            : source(profile, { name, scope }),
      }
    : {};

const commandContext = (
  input: CliInvocation,
  parsed: ParsedArguments,
  scope?: Scope.Scope,
): CommandContext => ({
  ...nodeBinder(input.dependencies, parsed.profile, scope),
  dependencies: resolveInvocationDependencies(
    input.dependencies,
    parsed,
    scope,
  ),
  io: parsed.noInput ? { ...input.io, interactive: false } : input.io,
  json: parsed.json,
  ...(parsed.node === undefined ? {} : { node: parsed.node }),
  ...(parsed.profile === undefined ? {} : { profile: parsed.profile }),
  version: input.version,
});

type ErrorContext = { readonly io: CliIo; readonly json: boolean };

/**
 * A usage error reports invalid_argument (exit 64) with the nearest
 * command's usage; a refusal, its own error without usage; anything else,
 * internal_error (70).
 */
const reportFailure = (
  error: unknown,
  context: ErrorContext,
  tokens: readonly string[],
): number => {
  if (error instanceof CliRefusalError)
    return reportError(error.error, context);
  return error instanceof CliArgumentError
    ? reportError(createArgumentError(error.message), {
        ...context,
        usage: usageHint(tokens),
      })
    : reportError(
        {
          code: "internal_error",
          message: "Maia CLI command failed.",
          retryable: false,
        },
        context,
      );
};

/** Reports a failed invocation; a thrown CliArgumentError is a usage error, a CliRefusalError a refusal. */
const reportFailures = (
  effect: Effect.Effect<number, CliArgumentError>,
  context: ErrorContext,
  tokens: readonly string[],
): Effect.Effect<number> =>
  effect.pipe(
    Effect.catchDefect((defect) =>
      defect instanceof CliArgumentError || defect instanceof CliRefusalError
        ? Effect.fail(defect)
        : Effect.die(defect),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.sync(() =>
            reportFailure(Cause.squash(cause), context, tokens),
          ),
    ),
  );

const isHelpInvocation = (parsed: ParsedArguments): boolean =>
  parsed.help || parsed.tokens[0] === undefined || parsed.tokens[0] === "help";

const helpNode = (parsed: ParsedArguments): TreeNode => {
  const strict = parsed.tokens[0] === "help";
  const end = parsed.tokens.indexOf("--");
  const tokens = end === -1 ? parsed.tokens : parsed.tokens.slice(0, end);
  const path = strict ? tokens.slice(1) : tokens;
  const { consumed, node } = findNode(path);
  if (consumed < path.length && (strict || node.forms.length === 0))
    throw new CliArgumentError(unknownPathMessage(path));
  return node;
};

/**
 * Help for the root or one command: `help <path>` names the whole path;
 * `<path> --help` may keep a leaf's arguments. Help never reaches a Node.
 */
const runHelp = (
  input: CliInvocation,
  parsed: ParsedArguments,
): Effect.Effect<number, CliArgumentError> =>
  Effect.sync(() => {
    const node = helpNode(parsed);
    const root = node.path.length === 0;
    writeSuccess(
      root
        ? createHelpTree(input.version)
        : createNodeHelp(input.version, node),
      { io: input.io, json: parsed.json },
      () => (root ? formatRootHelp(input.version) : formatNodeHelp(node)),
    );
    return 0;
  });

/** The leaf the leading tokens name; a group or an unknown word is a usage error. */
const findLeaf = (
  typed: readonly string[],
): { readonly leaf: TreeNode; readonly rest: readonly string[] } => {
  const tokens =
    typed[0] === "--version" ? ["version", ...typed.slice(1)] : typed;
  const { consumed, node } = findNode(tokens);
  if (node.forms.length === 0)
    throw new CliArgumentError(unknownPathMessage(tokens));
  return {
    leaf: node,
    rest: currentOptionSpellings(node.path, tokens.slice(consumed)),
  };
};

/**
 * The node the parsed arguments name by the CLI's own rules, and the tokens
 * after it: a help node, or a leaf that takes the global options given.
 * Throws the usage error the CLI reports.
 */
export const resolveCommand = (
  parsed: ParsedArguments,
): { readonly node: TreeNode; readonly rest: readonly string[] } => {
  if (isHelpInvocation(parsed)) return { node: helpNode(parsed), rest: [] };
  const { leaf, rest } = findLeaf(parsed.tokens);
  checkGlobalOptions(parsed, leaf, isNodeBacked(leaf) && leaf.remote !== false);
  return { node: leaf, rest };
};

/** Loads the leaf's feature module and runs its runner. */
const leafProgram = (
  leaf: TreeNode,
  rest: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const reference = leaf.run;
  if (reference === undefined) return Effect.die(new Error("No runner."));
  const [load, name] = reference;
  return Effect.flatMap(Effect.promise(load), (module) => {
    const runner: unknown = Reflect.get(module, name);
    return typeof runner === "function"
      ? (runner as LeafRunner)(rest, context)
      : Effect.die(new Error(`No runner ${name}.`));
  });
};

/** Runs a program with the CLI's services, loaded with the first command that needs them. */
const withCliServices = <TValue>(
  program: Effect.Effect<TValue, CliArgumentError, CliServices>,
): Effect.Effect<TValue, CliArgumentError> =>
  Effect.promise(() => import("./services.js")).pipe(
    Effect.flatMap((services) => services.provideCliServices(program)),
  );

/**
 * Resolves the leaf's references and missing scope through the Node, then
 * runs it with exact IDs; a person sees each resolution on standard error.
 */
const runPrepared = (
  leaf: TreeNode,
  rest: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const usage = leaf.forms[0]?.usage ?? "";
  if (!REFERENCE_USAGE.test(usage) || context.dependencies.call === undefined)
    return leafProgram(leaf, rest, context);
  return Effect.promise(() => import("../reference/index.js")).pipe(
    Effect.flatMap((module) =>
      module.prepareLeaf({
        context,
        cwd: module.workingFolder(context.io.cwd),
        tokens: rest,
        usage,
      }),
    ),
    Effect.flatMap((prepared) =>
      prepared.ok
        ? leafProgram(leaf, prepared.tokens, prepared.context)
        : Effect.succeed(prepared.exitCode),
    ),
  );
};

/**
 * Runs the leaf on the Node its route's exact ID selects, when it declares a
 * route (D-175), then resolves its references there. A route checks its
 * arguments with `--node` too, so two alternatives refuse on any Node.
 */
const runResolved = (
  leaf: TreeNode,
  rest: readonly string[],
  context: CommandContext,
): Effect.Effect<number, CliArgumentError> => {
  const { forms, route } = leaf;
  const prepared = (bound: CommandContext) => runPrepared(leaf, rest, bound);
  if (route === undefined) return withCliServices(prepared(context));
  const routed = {
    argument: route,
    tokens: rest,
    usage: forms[0]?.usage ?? "",
  };
  return withCliServices(
    Effect.flatMap(
      Effect.promise(() => import("../address-space/index.js")),
      (module) => module.routeLeaf(context, routed, prepared),
    ),
  );
};

/** Runs the leaf's gate, when it declares one, before the leaf asks any Node. */
const runGated = (
  leaf: TreeNode,
  rest: readonly string[],
  context: CommandContext,
): Effect.Effect<number, CliArgumentError> => {
  const program = runResolved(leaf, rest, context);
  if (leaf.gate === undefined) return program;
  const [load, name] = leaf.gate;
  return Effect.flatMap(Effect.promise(load), (module) => {
    const gate: unknown = Reflect.get(module, name);
    return typeof gate === "function"
      ? Effect.andThen((gate as LeafGate)(rest, context, leaf.path), program)
      : Effect.die(new Error(`No gate ${name}.`));
  });
};

/**
 * Status words take colour on a terminal. A local command not marked
 * `node: true`, `agent` among them, reads no environment, so it cannot honour
 * `NO_COLOR` and stays plain.
 */
const withColor = (
  input: CliInvocation,
  {
    environment,
    leaf,
    parsed,
  }: {
    readonly environment: EnvironmentOptions;
    readonly leaf: TreeNode;
    readonly parsed: ParsedArguments;
  },
): CliInvocation => ({
  ...input,
  io: {
    ...input.io,
    color: isNodeBacked(leaf) && colorOn(parsed.json, environment, input.io),
  },
});

const runParsed = (
  input: CliInvocation,
  parsed: ParsedArguments,
): Effect.Effect<number, CliArgumentError> => {
  if (isHelpInvocation(parsed)) return runHelp(input, parsed);
  return Effect.gen(function* () {
    const { node: leaf, rest } = resolveCommand(parsed);
    const environment = yield* readEnvironment(leaf);
    const resolved = resolveOptions(parsed, leaf, environment);
    if (
      parsed.node === undefined &&
      resolved.node !== undefined &&
      !parsed.json
    )
      input.io.stderr(`node: ${resolved.node} (MAIA_NODE)\n`);
    const invocation = withColor(input, { environment, leaf, parsed });
    const run = (scope: Scope.Scope) =>
      Effect.suspend(() =>
        runGated(leaf, rest, commandContext(invocation, resolved, scope)),
      );
    return yield* atConfiguredLogLevel(
      isNodeBacked(leaf) ? input.logLevel?.(resolved.profile) : undefined,
      { io: input.io, json: parsed.json },
      Effect.scoped(Effect.flatMap(Effect.scope, run)),
    );
  });
};

const executeCli = (input: CliInvocation): Effect.Effect<number> =>
  Effect.suspend(() => {
    const invocation = parseInvocation(input);
    if (!invocation.ok) return Effect.succeed(invocation.exitCode);
    const { parsed } = invocation;
    return reportFailures(
      runParsed(input, parsed),
      { io: input.io, json: parsed.json },
      parsed.tokens,
    );
  });

/**
 * The CLI over a dependency binding: one Effect per invocation, failing never.
 * A Node-backed command runs at the level `logLevel` finds; without one, the
 * CLI reads no file and the default level applies.
 */
export const makeCli =
  (dependencies: CliDependencySource, logLevel?: LogLevelSource) =>
  (
    arguments_: readonly string[],
    version: string,
    io: CliIo,
  ): Effect.Effect<number> =>
    executeCli({
      arguments_,
      dependencies,
      io,
      logLevel,
      version,
    });

const loadProjectWorkspace = () => import("../project-workspace/index.js");
const loadProvider = () => import("../provider/index.js");
const loadOrchestration = () => import("../orchestration/index.js");
const loadSession = () => import("../session/index.js");
const loadTerminal = () => import("../terminal/index.js");
const loadTurn = () => import("../session/turn/index.js");
const loadStatus = () => import("../status/index.js");
const loadContext = () => import("../context/index.js");
const loadContainer = () => import("../container/index.js");
const loadHold = () => import("../hold/index.js");
const loadRoutine = () => import("../routine/index.js");
const loadImport = () => import("../import/index.js");
const loadInteraction = () => import("../session/interaction/index.js");
const loadConnection = () => import("../connection/index.js");
const loadIntegration = () => import("../integration/index.js");
const loadPresentation = () => import("../presentation/index.js");
const loadMcp = () => import("../mcp/index.js");
const loadPortLease = () => import("../port-lease/index.js");
const loadApproval = () => import("../session/approval/index.js");
const loadInbox = () => import("../inbox/index.js");
const loadRemoteNode = () => import("../remote-node/index.js");
const loadRunLedger = () => import("../run-ledger/index.js");
const loadBoard = () => import("../board/index.js");
const loadProjectGuard = () => import("../project-guard/index.js");
const loadProjectInstructions = () =>
  import("../project-instructions/index.js");
const loadSecret = () => import("../secret/index.js");
const loadProjectKnowledge = () => import("../project-knowledge/index.js");
const loadProjectPage = () => import("../project-page/index.js");
const loadAgents = () => import("../agents/index.js");
const loadWebhooks = () => import("../webhooks/index.js");
const loadMcpServers = () => import("../mcp-servers/index.js");
const loadProjectLinks = () => import("../project-links/index.js");
const loadGithub = () => import("../github/index.js");
const loadGoal = () => import("../goal/index.js");
const loadTrigger = () => import("../trigger/index.js");
const loadPairing = () => import("../pairing/index.js");
const loadPairedNode = () => import("../paired-node/index.js");
const loadPrincipal = () => import("../principal/index.js");
const loadNodeSnapshot = () => import("../node-snapshot/index.js");
const loadNodeUpdate = () => import("../node-update/index.js");
const loadSkillsSync = () => import("../skills-sync/index.js");
const loadPanel = () => import("../panel/index.js");
const loadReach = () => import("../reach/index.js");
const loadLocalNode = () => import("../local-node/index.js");
const loadLaunch = () => import("../local-node/launch/index.js");
const loadBootstrap = () => import("../team-workspace/index.js");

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

/** The Nodes this profile paired with, kept in this machine's files: listing them asks no Node. */
const pairedNodeDependencies = (
  profile: string | undefined,
): PairedNodeCliDependencies => {
  const client = Effect.map(Effect.promise(loadPairedNode), (module) =>
    module.makePairedNodeClient(profile),
  );
  return {
    addPairedNode: (input) =>
      Effect.flatMap(client, (paired) => paired.addPairedNode(input)),
    forgetPairedNode: (name) =>
      Effect.flatMap(client, (paired) => paired.forgetPairedNode(name)),
    listPairedNodes: () =>
      Effect.flatMap(client, (paired) => paired.listPairedNodes()),
  };
};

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
        "planMaiaAgentIntegration",
        "statusMaiaAgentIntegration",
        "applyMaiaAgentIntegration",
        "removeMaiaAgentIntegration",
        "planPiIntegration",
        "statusPiIntegration",
        "applyPiIntegration",
        "removePiIntegration",
        "planAntigravityIntegration",
        "statusAntigravityIntegration",
        "applyAntigravityIntegration",
        "removeAntigravityIntegration",
        "planGrokCliIntegration",
        "statusGrokCliIntegration",
        "applyGrokCliIntegration",
        "removeGrokCliIntegration",
      ],
    },
  ),
  ...lazyDependencies(
    loadConnection,
    (module, node) => module.makeConnectionClient(node),
    {
      ...binding,
      names: [
        "confirmConnectionGrant",
        "confirmConnectionPool",
        "createConnection",
        "createGatewayConnection",
        "listConnectionGrants",
        "listConnectionPools",
        "listConnections",
        "listInstalledHarnesses",
        "previewConnectionGrant",
        "previewConnectionPool",
        "listConnectionModels",
        "showConnection",
        "showConnectionUsage",
        "setConnectionCapacity",
        "setConnectionState",
        "startConnectionLogin",
        "completeConnectionLogin",
        "detectConnections",
        "previewSystemConnections",
        "confirmSystemConnections",
        "refreshConnectionUpkeep",
        "previewConnectionUpkeep",
        "confirmConnectionUpkeep",
        "previewHarnessInstall",
        "confirmHarnessInstall",
        "previewHarnessUpdate",
        "confirmHarnessUpdate",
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
        "listContainerIndex",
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
        "searchSessionHistory",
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
    loadRoutine,
    (module, node) => module.makeRoutineCliClient(node),
    {
      ...binding,
      names: [
        "listRoutines",
        "listRoutineRuns",
        "showRoutine",
        "previewRoutineCreate",
        "confirmRoutineCreate",
        "pauseRoutine",
        "resumeRoutine",
        "previewRoutineDisable",
        "confirmRoutineDisable",
        "previewRoutineRun",
        "confirmRoutineRun",
        "previewRoutineUpdate",
        "confirmRoutineUpdate",
        "previewRoutineMove",
        "confirmRoutineMove",
        "listRoutineTriggers",
        "previewRoutineTriggerCreate",
        "confirmRoutineTriggerCreate",
        "disableRoutineTrigger",
      ],
    },
  ),
  ...lazyDependencies(
    loadProjectWorkspace,
    (module, node) => module.makeProjectLookupClient(node),
    {
      ...binding,
      names: [
        "discoverProjects",
        "listWorkspaceCodeHostIssues",
        "listWorkspaceCodeHostPullRequests",
        "showWorkspaceCodeHostAccess",
      ],
    },
  ),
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
        "previewProjectArchive",
        "confirmProjectArchive",
        "previewProjectRestore",
        "confirmProjectRestore",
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
        "clearSessionSnooze",
        "confirmSessionBackgroundCancel",
        "confirmSessionFork",
        "confirmSessionSwitch",
        "applyExecutionRelocation",
        "confirmAgentPermission",
        "previewAgentPermission",
        "createSession",
        "diffSession",
        "listSessionBackgroundJobs",
        "listSessionEvents",
        "planExecutionRelocation",
        "reconcileExecutionRelocation",
        "listSessions",
        "markSessionRead",
        "observeSessions",
        "planSessions",
        "pinSession",
        "previewSessionBackgroundCancel",
        "previewSessionFork",
        "previewSessionSwitch",
        "renameSession",
        "resumeSession",
        "runSessions",
        "searchSessions",
        "sendAttachedSessionMessage",
        "setSessionSettings",
        "setSessionSnooze",
        "setSessionUsageLimit",
        "showExecutionRelocation",
        "showSession",
        "showSessionGitStatus",
        "showSessionPlacement",
        "waitSession",
        "startSession",
        "unarchiveSession",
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
        "readTerminalScreen",
        "releaseTerminalController",
        "requestTerminalController",
        "resizeTerminal",
        "showTerminal",
        "showTerminalControllerRequest",
        "signalTerminal",
        "waitTerminal",
        "writeTerminalInput",
      ],
    },
  ),
  ...lazyDependencies(loadTurn, (module, node) => module.makeTurnClient(node), {
    ...binding,
    names: [
      "cancelTurn",
      "confirmTurnSteer",
      "editQueuedTurn",
      "interruptTurn",
      "listTurnQueue",
      "previewTurnSteer",
      "promoteQueuedTurn",
      "readTurnAttachment",
      "sendTurn",
      "showTurn",
      "showTurnAttachmentPolicy",
      "waitTurns",
    ],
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
    loadInbox,
    (module, node) => module.makeInboxClient(node),
    {
      ...binding,
      names: [
        "listInbox",
        "respondToInboxItem",
        "settleInboxItem",
        "showInboxItem",
        "snoozeInboxItem",
      ],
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
    loadBoard,
    (module, node) => module.makeBoardClient(node),
    {
      ...binding,
      names: [
        "assignBoardTask",
        "cancelBoardTask",
        "claimBoardTask",
        "completeBoardTask",
        "confirmDelegateBoardTask",
        "createBoardTask",
        "failBoardTask",
        "listBoardTasks",
        "planBoardTasks",
        "postBoardMessage",
        "previewDelegateBoardTask",
        "promoteBoardThread",
        "readBoardPath",
        "releaseBoardTask",
        "renewBoardTask",
        "reopenBoardTask",
        "replaceBoardTaskNeeds",
        "replyToBoardMessage",
        "showBoardTask",
        "showBoardThread",
        "updateBoardTask",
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
    loadProjectInstructions,
    (module, node) => module.makeProjectInstructionsClient(node),
    {
      ...binding,
      names: [
        "confirmProjectInstructionsChange",
        "previewProjectInstructionsChange",
        "showProjectInstructions",
      ],
    },
  ),
  ...lazyDependencies(
    loadProjectPage,
    (module, node) => module.makeProjectPageClient(node),
    {
      ...binding,
      names: [
        "archiveProjectPage",
        "createProjectPage",
        "listProjectPageHistory",
        "listProjectPages",
        "moveProjectPage",
        "patchProjectPage",
        "restoreProjectPage",
        "showProjectPage",
      ],
    },
  ),
  ...lazyDependencies(
    loadSecret,
    (module, node) => module.makeSecretClient(node),
    { ...binding, names: ["confirmSecretSet", "previewSecretSet"] },
  ),
  ...lazyDependencies(
    loadProjectKnowledge,
    (module, node) => module.makeProjectKnowledgeClient(node),
    {
      ...binding,
      names: [
        "commitProjectKnowledgeAdd",
        "confirmProjectKnowledgeAdd",
        "confirmProjectKnowledgeRemove",
        "listProjectKnowledge",
        "previewProjectKnowledgeAdd",
        "previewProjectKnowledgeRemove",
        "sendProjectKnowledgeChunk",
      ],
    },
  ),
  ...lazyDependencies(
    loadAgents,
    (module, node) => module.makeAgentsClient(node),
    {
      ...binding,
      names: [
        "confirmAgentChange",
        "detectAgents",
        "listAgents",
        "previewAgentChange",
        "showAgent",
      ],
    },
  ),
  ...lazyDependencies(
    loadWebhooks,
    (module, node) => module.makeWebhooksClient(node),
    {
      ...binding,
      names: [
        "confirmWebhookChange",
        "listWebhookDeliveries",
        "listWebhooks",
        "previewWebhookChange",
      ],
    },
  ),
  ...lazyDependencies(
    loadMcpServers,
    (module, node) => module.makeMcpServersClient(node),
    {
      ...binding,
      names: [
        "confirmMcpServerChange",
        "listMcpServers",
        "previewMcpServerChange",
      ],
    },
  ),
  ...lazyDependencies(
    loadProjectLinks,
    (module, node) => module.makeProjectLinksClient(node),
    {
      ...binding,
      names: [
        "confirmProjectLinkChange",
        "listProjectLinks",
        "previewProjectLinkChange",
      ],
    },
  ),
  ...lazyDependencies(
    loadGithub,
    (module, node) => module.makeGithubCliClient(node),
    {
      ...binding,
      names: [
        "confirmPullRequestChecksRerun",
        "confirmPullRequestMerge",
        "confirmSessionGitShip",
        "createGithubConnection",
        "linkPullRequest",
        "previewPullRequestChecksRerun",
        "previewPullRequestMerge",
        "previewSessionGitShip",
        "readPullRequestCheckLogs",
        "revokeGithubConnection",
        "showGithubConnections",
        "showPullRequestStatus",
        "showWatchedSession",
        "unlinkPullRequest",
        "watchPullRequest",
      ],
    },
  ),
  ...lazyDependencies(
    loadGoal,
    (module, node) => module.makeGoalCliClient(node),
    {
      ...binding,
      names: [
        "clearGoal",
        "confirmSessionPause",
        "listGoals",
        "markGoal",
        "previewSessionPause",
        "setGoal",
        "showGoal",
        "transitionGoal",
        "updateGoal",
      ],
    },
  ),
  ...lazyDependencies(
    loadTrigger,
    (module, node) => module.makeTriggerCliClient(node),
    {
      ...binding,
      names: ["cancelTriggers", "createTrigger", "listTriggers", "showTrigger"],
    },
  ),
  ...lazyDependencies(
    loadPairing,
    (module, node) => module.makePairingClient(node),
    {
      ...binding,
      names: [
        "confirmPairing",
        "previewPairing",
        "redeemPairing",
        "showPairings",
      ],
    },
  ),
  ...lazyDependencies(
    loadPrincipal,
    (module, node) => module.makePrincipalClient(node),
    {
      ...binding,
      names: ["confirmPrincipal", "previewPrincipal", "showPrincipals"],
    },
  ),
  ...lazyDependencies(
    loadNodeSnapshot,
    (module, node) => module.makeNodeSnapshotClient(node),
    {
      ...binding,
      names: [
        "confirmNodeSnapshotRestore",
        "createNodeSnapshot",
        "previewNodeSnapshotRestore",
      ],
    },
  ),
  ...lazyDependencies(
    loadNodeUpdate,
    (module, node) => module.makeNodeUpdateClient(node),
    {
      ...binding,
      names: [
        "checkNodeUpdate",
        "confirmNodeUpdateApply",
        "confirmNodeUpdateRollback",
        "getNodeUpdatePolicy",
        "pauseNodeUpdate",
        "previewNodeUpdateApply",
        "previewNodeUpdateRollback",
        "resumeNodeUpdate",
        "setNodeUpdatePolicy",
        "showNodeUpdate",
        "showNodeUpdateStatus",
      ],
    },
  ),
  ...lazyDependencies(
    loadSkillsSync,
    (module, node) => module.makeSkillsSyncClient(node),
    {
      ...binding,
      names: ["confirmSkillsSync", "previewSkillsSync", "showSkillsSync"],
    },
  ),
  ...lazyDependencies(
    loadPanel,
    (module, node) => module.makePanelClient(node),
    { ...binding, names: ["openBrowser", "panelAddress"] },
  ),
  ...lazyDependencies(
    loadReach,
    (module, node) => module.makeReachClient(node),
    {
      ...binding,
      names: ["confirmReach", "previewReach", "showReach"],
    },
  ),
  ...lazyDependencies(
    loadRemoteNode,
    (module, node) => module.makeRemoteNodeClient(node),
    {
      ...binding,
      names: [
        "confirmRemoteNodeInstall",
        "confirmRemoteNodeRegister",
        "confirmRemoteNodeRemove",
        "listRemoteNodes",
        "previewRemoteNodeInstall",
        "previewRemoteNodeRegister",
        "previewRemoteNodeRemove",
      ],
    },
  ),
  ...lazyDependencies(
    loadLocalNode,
    (module, node) => module.makeCallClient(node),
    { ...binding, names: ["call"] },
  ),
  ...lazyDependencies(
    loadBootstrap,
    (module, node) => module.makeBootstrapClient(node),
    { ...binding, names: ["applyBootstrap", "previewBootstrap"] },
  ),
  confirmOnTerminal: (request) =>
    Effect.promise(loadBootstrap).pipe(
      Effect.flatMap((module) => module.confirmOnControllingTerminal(request)),
    ),
  startBootstrapNode: (profile) =>
    Effect.promise(loadBootstrap).pipe(
      Effect.flatMap((module) => module.startBootstrapNode(profile)),
    ),
  ...lazyDependencies(loadMcp, (module, node) => module.makeMcpClient(node), {
    ...binding,
    names: ["callCoordinatorTool", "serveMcp"],
  }),
  ...lazyDependencies(
    loadStatus,
    (module, node) => module.makeStatusClient(node),
    { ...binding, names: ["createMonitorBootstrap", "readStatus"] },
  ),
  ...pairedNodeDependencies(binding.profile),
  startLocalNode: (profile, version) =>
    Effect.flatMap(Effect.promise(loadLaunch), (module) =>
      module.startLocalNode(profile, version),
    ),
});

/**
 * The default dependencies, each loading its command module on first use. A
 * connector replaces the SDK's Node discovery; tests use one to reach a
 * scripted Node.
 */
/** A connector to the registered Node `remote`, loaded with its first request; one bridge per invocation. */
const bridgeConnector = (
  remote: CliRemoteNode,
  local: CliNodeConnector | undefined,
  ssh: SshLayer | undefined,
): CliNodeConnector => {
  const cache: { connector?: CliNodeConnector } = {};
  return (options) =>
    Effect.promise(loadRemoteNode).pipe(
      Effect.flatMap((module) => {
        cache.connector ??= module.makeRemoteNodeConnector({
          ...(local === undefined ? {} : { local }),
          name: remote.name,
          scope: remote.scope,
          ...(ssh === undefined ? {} : { ssh }),
        });
        return cache.connector(options);
      }),
    );
};

/** The Node this profile paired as `remote`'s name, over HTTP; else the registered Node over its bridge. */
const remoteConnector = (
  remote: CliRemoteNode,
  binding: { readonly local?: CliNodeConnector; readonly profile?: string },
  ssh: SshLayer | undefined,
): CliNodeConnector => {
  const cache: { connector?: CliNodeConnector } = {};
  const { local, profile } = binding;
  return (options) =>
    Effect.promise(loadPairedNode).pipe(
      Effect.flatMap((module) => {
        cache.connector ??= module.pairedOr({
          fallback: bridgeConnector(remote, local, ssh),
          name: remote.name,
          registered: (options) =>
            Effect.flatMap(Effect.promise(loadRemoteNode), (remoteNode) =>
              remoteNode.isRegisteredNode({
                ...(local === undefined ? {} : { local }),
                name: remote.name,
                options,
              }),
            ),
          ...(profile === undefined ? {} : { profile }),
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

/** `ssh` replaces the process spawner that reaches a remote Node; tests pass a fake. */
export const makeCliDependencies =
  (connector?: CliNodeConnector, ssh?: SshLayer): CliDependencyResolver =>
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
            connector: remoteConnector(
              remote,
              {
                ...(connector === undefined ? {} : { local: connector }),
                ...(profile === undefined ? {} : { profile }),
              },
              ssh,
            ),
            remote: true,
          }),
          runVendorLogin: remoteSignIn(remote, binding),
        };
  };

/** `log.level` of the profile's `config.toml`; the module loads with the first Node-backed command, never for `help` or `version`. */
const loadConfiguredLogLevel: LogLevelSource = (profile) =>
  Effect.promise(() => import("./log-level.js")).pipe(
    Effect.flatMap((module) => module.configuredLogLevel(profile)),
  );

export const runCli = makeCli(makeCliDependencies(), loadConfiguredLogLevel);

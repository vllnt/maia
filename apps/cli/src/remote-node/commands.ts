import { resolve } from "node:path";
import process from "node:process";

import {
  type ProtocolError,
  type RemoteNodeInstallConfirmParameters,
  remoteNodeInstallConfirmParametersSchema,
  type RemoteNodeInstallPreviewParameters,
  type RemoteNodeInstallPreviewResult,
  type RemoteNodeRecord,
  type RemoteNodeRegisterConfirmParameters,
  remoteNodeRegisterConfirmParametersSchema,
  type RemoteNodeRemoveConfirmParameters,
  remoteNodeRemoveConfirmParametersSchema,
} from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import type * as Crypto from "effect/Crypto";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import {
  askToConfirm,
  CliArgumentError,
  type CliDependencies,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  jsonLine,
  LOCAL_NODE,
  type ParsedOptions,
  parseOptions,
  promptOrRefuse,
  readPipedPreview,
  readTwoPhaseMode,
  reportError,
  requestedTwoPhaseMode,
  requireNoArguments,
  requirePositionals,
  TWO_PHASE_FLAGS,
  type TwoPhaseMode,
  writeSuccess,
} from "../command-line/index.js";
import {
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
} from "../local-node/index.js";

import {
  type CutSession,
  ensureRunning,
  instanceOf,
  LifecycleError,
  type LocalLifecycle,
  previewRestart,
  restart,
  type RestartPreview,
} from "./lifecycle.js";
import { withReachability } from "./reachability.js";
import { ACTIVE_SESSIONS_QUERY, readingOf, unknownReading } from "./reading.js";
import {
  installedText,
  listText,
  planText,
  registerPlanText,
  removedText,
} from "./text.js";

/** Each request long-polls this long, under the Node API's 5 s deadline. */
const WAIT_MS = 3500;
const PROBE_DEADLINE = Duration.minutes(3);
const JOB_DEADLINE = Duration.minutes(20);
const EXIT_UNAVAILABLE = 69;
const EXIT_TEMPORARY = 75;
const cancelled = (context: CommandContext): number => {
  context.io.stderr("Cancelled; nothing changed on the host.\n");
  return 1;
};

class NodeCommandError extends Data.TaggedError("NodeCommandError")<{
  readonly error: ProtocolError;
}> {}

/** The Node's result, or its error as a typed failure. */
const required = <TValue>(
  effect: CliNodeEffect<TValue>,
): Effect.Effect<TValue, NodeCommandError, Crypto.Crypto> =>
  Effect.flatMap(effect, (result: CliNodeResult<TValue>) =>
    result.ok
      ? Effect.succeed(result.value)
      : Effect.fail(new NodeCommandError({ error: result.error })),
  );

const operation = <TOperation>(value: TOperation | undefined): TOperation => {
  if (value === undefined)
    throw new CliArgumentError("Remote Nodes are unavailable in this CLI.");
  return value;
};

/** A registered name from a host: `ubuntu@192.0.2.5` becomes `192-0-2-5`. */
export const nameFromHost = (host: string): string => {
  const name = (host.split("@").at(-1) ?? "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+/u, "")
    .slice(0, 63)
    .replace(/-+$/u, "");
  if (name === "")
    throw new CliArgumentError("Name the Node with --name <name>.");
  return name;
};

const readKeep = (value = "3"): number => {
  if (!/^[2-8]$/u.test(value))
    throw new CliArgumentError("--keep must be 2 to 8.");
  return Number(value);
};

const ADD_OPTIONS = new Set([
  "--claude-bin",
  "--codex-bin",
  "--command-id",
  "--keep",
  "--name",
  "--node-runtime",
  "--release",
  "--remote-profile",
  "--root",
]);

const optionalBinaries = (options: ReadonlyMap<string, string>) => {
  const codexBin = options.get("--codex-bin");
  const claudeBin = options.get("--claude-bin");
  return {
    ...(claudeBin === undefined ? {} : { claudeBin }),
    ...(codexBin === undefined ? {} : { codexBin }),
  };
};

const CONFIRM_FLAGS = new Set(TWO_PHASE_FLAGS);

/** `local` names this machine's own Node, so no remote Node takes it. */
const readName = (name: string): string => {
  if (name === LOCAL_NODE)
    throw new CliArgumentError(
      "The name 'local' is this machine's Node: name the Node with --name <name>.",
    );
  return name;
};

/** The Node.js build the release pins for a remote host. */
const PINNED_NODE_VERSION = "24.22.1";

type Interpreter = {
  readonly arch: string;
  readonly execPath: string;
  readonly platform: string;
  readonly version: string;
};

const thisNode: Interpreter = {
  arch: process.arch,
  execPath: process.execPath,
  platform: process.platform,
  version: process.versions.node,
};

/**
 * `--node-runtime` when given. Without it, the Node.js running this command,
 * if that is the linux-x64 build the release pins: a person who installed
 * Maia from npm already has that file. Any other build must name the flag.
 */
export const nodeRuntimeOf = (
  flag: string | undefined,
  interpreter: Interpreter,
): string => {
  if (flag !== undefined) return flag;
  if (
    interpreter.platform === "linux" &&
    interpreter.arch === "x64" &&
    interpreter.version === PINNED_NODE_VERSION
  )
    return interpreter.execPath;
  throw new CliArgumentError(
    `--node-runtime is required: this Node.js is ${interpreter.platform}-${interpreter.arch} ${interpreter.version}, and a remote host needs a linux-x64 ${PINNED_NODE_VERSION} build.`,
  );
};

const readAdd = ({ options, positionals }: ParsedOptions) => {
  requirePositionals(positionals, 1);
  const host = positionals[0] ?? "";
  const release = options.get("--release");
  const runtime = nodeRuntimeOf(options.get("--node-runtime"), thisNode);
  return {
    commandId: options.get("--command-id"),
    parameters: {
      ...optionalBinaries(options),
      host,
      keep: readKeep(options.get("--keep")),
      name: readName(options.get("--name") ?? nameFromHost(host)),
      nodeRuntime: resolve(process.cwd(), runtime),
      profile: options.get("--remote-profile") ?? "default",
      ...(release === undefined
        ? {}
        : { release: resolve(process.cwd(), release) }),
      root: options.get("--root") ?? "~/.maia",
    },
  };
};

/** The leaf asks a person at a terminal; `--yes` and `--confirm-stdin` confirm for a script. */
const confirmed = (
  context: CommandContext,
  question: string,
  mode: TwoPhaseMode,
): Effect.Effect<boolean> =>
  mode === "prompt" ? askToConfirm(context, question) : Effect.succeed(true);

/** What `--dry-run` prints and `--confirm-stdin` reads back: the request and its preview. */
type Planned<TParameters, TPreview> = {
  readonly parameters: TParameters;
  readonly preview: TPreview;
};

/** A piped plan's request with the preview's digests and proof, as its confirmation takes them. */
const pipedPlan = (piped: object, longPolled = true): object => {
  const parameters: unknown = Reflect.get(piped, "parameters");
  const preview: unknown = Reflect.get(piped, "preview");
  if (
    typeof parameters !== "object" ||
    parameters === null ||
    typeof preview !== "object" ||
    preview === null
  )
    return {};
  const planDigest: unknown = Reflect.get(preview, "planDigest");
  return {
    ...parameters,
    inputDigest: Reflect.get(preview, "inputDigest"),
    ...(planDigest === undefined ? {} : { planDigest }),
    proof: Reflect.get(preview, "proof"),
    ...(longPolled ? { waitMs: WAIT_MS } : {}),
  };
};

const notSettled = () =>
  new NodeCommandError({
    error: {
      code: "deadline_exceeded",
      message:
        "The remote Node did not settle in time; maia node list shows where it stands.",
      retryable: true,
    },
  });

/** Repeats a long-polled request until its answer settles or the deadline passes. */
const repeatUntil = <TValue>(
  effect: Effect.Effect<TValue, NodeCommandError, Crypto.Crypto>,
  settled: (value: TValue) => boolean,
  deadline: Duration.Input,
) =>
  effect.pipe(
    Effect.repeat({
      schedule: Schedule.spaced(Duration.millis(250)),
      until: settled,
    }),
    Effect.timeoutOrElse({
      duration: deadline,
      orElse: () => Effect.fail(notSettled()),
    }),
  );

/** `--json` prints the lossless result; text keeps short lines a person or a model reads. */
const write = (
  context: CommandContext,
  output: { readonly command: string; readonly result: unknown },
  text: string,
) => {
  context.io.stdout(
    context.json ? jsonLine({ ok: true, result: output }) : text,
  );
};

const exitFor = (node: RemoteNodeRecord): number => {
  if (node.state === "ready" || node.state === "removed") return 0;
  return node.error?.code === "blocked" ? EXIT_UNAVAILABLE : EXIT_TEMPORARY;
};

const previewUntilSettled = (
  context: CommandContext,
  parameters: RemoteNodeInstallPreviewParameters,
) => {
  const preview = operation(context.dependencies.previewRemoteNodeInstall);
  if (!context.json) context.io.stderr(`Probing ${parameters.host}…\n`);
  return repeatUntil(
    required(preview({ ...parameters, waitMs: WAIT_MS })),
    (result: RemoteNodeInstallPreviewResult) => result.state !== "probing",
    PROBE_DEADLINE,
  );
};

const install = (
  context: CommandContext,
  confirmation: RemoteNodeInstallConfirmParameters,
) => {
  const confirm = operation(context.dependencies.confirmRemoteNodeInstall);
  if (!context.json)
    context.io.stderr(
      `Installing on ${confirmation.host}; a first install takes about a minute…\n`,
    );
  return repeatUntil(
    required(confirm(confirmation)),
    (result) => result.node.state !== "installing",
    JOB_DEADLINE,
  );
};

const finishInstall = (
  context: CommandContext,
  confirmation: RemoteNodeInstallConfirmParameters,
) =>
  Effect.gen(function* () {
    const result = yield* install(context, confirmation);
    write(
      context,
      { command: "node.remote.install.confirm", result },
      installedText(result.node),
    );
    return exitFor(result.node);
  });

const runConfirmedInstall = (context: CommandContext) =>
  Effect.flatMap(readPipedPreview(context), (piped) =>
    Effect.flatMap(
      confirmParameters(
        remoteNodeInstallConfirmParametersSchema,
        pipedPlan(piped),
      ),
      (confirmation) => finishInstall(context, confirmation),
    ),
  );

/** Probes the host and previews the plan; prints it unless a JSON confirmation follows. */
const planInstall = (
  context: CommandContext,
  parsed: ParsedOptions,
  requested: TwoPhaseMode | undefined,
) =>
  Effect.gen(function* () {
    const input = readAdd(parsed);
    const commandId = yield* commandIdentifier(input.commandId);
    const parameters = { ...input.parameters, commandId };
    const preview = yield* previewUntilSettled(context, parameters);
    const planned: Planned<typeof parameters, typeof preview> = {
      parameters,
      preview,
    };
    if (preview.state !== "ready" || !context.json || requested === "dry-run")
      write(
        context,
        { command: "node.remote.install.preview", result: planned },
        planText(preview),
      );
    return planned;
  });

/** `maia node install <host>`: probe, preview the plan, confirm, then install over SSH. */
export const runNodeInstall = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  guarded(
    Effect.gen(function* () {
      const parsed = parseOptions(tokens, ADD_OPTIONS, CONFIRM_FLAGS);
      const requested = requestedTwoPhaseMode(parsed.flags);
      if (requested === "confirm-stdin")
        return yield* runConfirmedInstall(context);
      const planned = yield* planInstall(context, parsed, requested);
      const { parameters, preview } = planned;
      if (preview.state !== "ready") return EXIT_UNAVAILABLE;
      if (requested === "dry-run") return 0;
      const mode = requested ?? promptOrRefuse(context);
      const question = `Install this plan on ${parameters.host} as ${parameters.name}?`;
      if (!(yield* confirmed(context, question, mode)))
        return cancelled(context);
      const { inputDigest, planDigest, proof } = preview;
      const proven = { inputDigest, planDigest, proof, waitMs: WAIT_MS };
      return yield* finishInstall(context, { ...parameters, ...proven });
    }),
    context,
  );

const REGISTER_OPTIONS = new Set([
  "--command-id",
  "--launcher",
  "--name",
  "--remote-profile",
]);

const readRegister = ({ options, positionals }: ParsedOptions) => {
  requirePositionals(positionals, 1);
  const host = positionals[0] ?? "";
  const launcherPath = options.get("--launcher");
  const profile = options.get("--remote-profile");
  return {
    commandId: options.get("--command-id"),
    parameters: {
      host,
      ...(launcherPath === undefined ? {} : { launcherPath }),
      name: readName(options.get("--name") ?? nameFromHost(host)),
      ...(profile === undefined ? {} : { profile }),
    },
  };
};

/** One request: a register records what the Node already greeted with. */
const finishRegister = (
  context: CommandContext,
  confirmation: RemoteNodeRegisterConfirmParameters,
) =>
  Effect.gen(function* () {
    const result = yield* required(
      operation(context.dependencies.confirmRemoteNodeRegister)(confirmation),
    );
    write(
      context,
      { command: "node.remote.register.confirm", result },
      installedText(result.node),
    );
    return exitFor(result.node);
  });

const confirmPipedRegister = (context: CommandContext) =>
  Effect.gen(function* () {
    const piped = yield* readPipedPreview(context);
    return yield* finishRegister(
      context,
      yield* confirmParameters(
        remoteNodeRegisterConfirmParametersSchema,
        pipedPlan(piped, false),
      ),
    );
  });

/** Greets the running Node and prints the record its confirmation writes. */
const planRegister = (context: CommandContext, parsed: ParsedOptions) =>
  Effect.gen(function* () {
    const input = readRegister(parsed);
    const commandId = yield* commandIdentifier(input.commandId);
    const parameters = { ...input.parameters, commandId };
    const preview = yield* required(
      operation(context.dependencies.previewRemoteNodeRegister)(parameters),
    );
    write(
      context,
      {
        command: "node.remote.register.preview",
        result: { parameters, preview },
      },
      registerPlanText(preview),
    );
    return { parameters, preview };
  });

/** `maia node register <host>`: greet the running Node, preview its record, confirm. */
export const runNodeRegister = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  guarded(
    Effect.gen(function* () {
      const parsed = parseOptions(
        tokens,
        REGISTER_OPTIONS,
        new Set(TWO_PHASE_FLAGS),
      );
      // Refuse before reaching the host when no person can confirm.
      const mode = readTwoPhaseMode(parsed.flags, context);
      if (mode === "confirm-stdin") return yield* confirmPipedRegister(context);
      const { parameters, preview } = yield* planRegister(context, parsed);
      if (mode === "dry-run") return 0;
      const question = `Register the Node on ${parameters.host} as ${parameters.name}?`;
      if (!(yield* confirmed(context, question, mode)))
        return cancelled(context);
      const { inputDigest, planDigest, proof } = preview;
      const proven = { inputDigest, planDigest, proof };
      return yield* finishRegister(context, { ...parameters, ...proven });
    }),
    context,
  );

/** This machine's own reading: its status and its active Sessions, `unknown` when its Node does not answer. */
const localReading = ({
  listSessions,
  readStatus,
}: Pick<CliDependencies, "listSessions" | "readStatus">) =>
  Effect.gen(function* () {
    const status = yield* readStatus();
    const sessions = yield* listSessions(ACTIVE_SESSIONS_QUERY);
    return readingOf({
      ...(sessions.ok ? { activeSessions: sessions.value.items.length } : {}),
      now: yield* Clock.currentTimeMillis,
      status,
    });
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(unknownReading("this machine's Node did not answer")),
    ),
  );

/** This machine's Node and every registered Node, each read now and at the same time. */
const observeFleet = (context: CommandContext, includeRemoved: boolean) =>
  Effect.gen(function* () {
    const listed = yield* required(
      operation(context.dependencies.listRemoteNodes)({ includeRemoved }),
    );
    const [nodes, reading] = yield* Effect.all(
      [
        withReachability(listed.nodes, context.dependencies.sshLayer),
        localReading(context.dependencies),
      ],
      { concurrency: 2 },
    );
    return { local: { name: LOCAL_NODE, reading, ...listed.local }, nodes };
  });

/** `maia node list`: this machine's Node and the remote Nodes it registered, each with what this CLI observed now (D-228, N1). */
export const runNodeList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  guarded(
    Effect.gen(function* () {
      const { flags, positionals } = parseOptions(
        tokens,
        new Set(),
        new Set(["--all"]),
      );
      requirePositionals(positionals, 0);
      const result = yield* observeFleet(context, flags.has("--all"));
      write(
        context,
        { command: "node.remote.list", result },
        listText(result.nodes, result.local),
      );
      return 0;
    }),
    context,
  );

const readRemove = ({ flags, options, positionals }: ParsedOptions) => {
  requirePositionals(positionals, 1);
  return {
    commandId: options.get("--command-id"),
    name: positionals[0] ?? "",
    purge: flags.has("--purge"),
  };
};

const removeQuestion = (node: RemoteNodeRecord, purge: boolean): string => {
  // A registered Node has no install root: remove forgets it.
  if (node.root === undefined)
    return `Forget ${node.name}? The Node on ${node.host} keeps running.`;
  return purge
    ? `Uninstall ${node.name} from ${node.host}:${node.root} and DELETE profile ${node.profile}'s state (its database)? Sign-ins there stay.`
    : `Uninstall ${node.name} from ${node.host}:${node.root}? Profile ${node.profile}'s state stays for a later add.`;
};

const registered = (context: CommandContext, name: string) =>
  Effect.flatMap(
    required(operation(context.dependencies.listRemoteNodes)({})),
    (listed) => {
      const node = listed.nodes.find((candidate) => candidate.name === name);
      return node === undefined
        ? Effect.fail(
            new CliArgumentError(`No remote Node is registered as ${name}.`),
          )
        : Effect.succeed(node);
    },
  );

const uninstall = (
  context: CommandContext,
  confirmation: RemoteNodeRemoveConfirmParameters,
) =>
  repeatUntil(
    required(
      operation(context.dependencies.confirmRemoteNodeRemove)(confirmation),
    ),
    (value) => value.node.state !== "removing",
    JOB_DEADLINE,
  );

const finishRemove = (
  context: CommandContext,
  confirmation: RemoteNodeRemoveConfirmParameters,
) =>
  Effect.gen(function* () {
    const result = yield* uninstall(context, confirmation);
    write(
      context,
      { command: "node.remote.remove.confirm", result },
      removedText(result.node),
    );
    return exitFor(result.node);
  });

const confirmPipedRemove = (context: CommandContext) =>
  Effect.gen(function* () {
    const piped = yield* readPipedPreview(context);
    return yield* finishRemove(
      context,
      yield* confirmParameters(
        remoteNodeRemoveConfirmParametersSchema,
        pipedPlan(piped),
      ),
    );
  });

/** The registered Node's removal request and the Node's preview of it. */
const planRemove = (context: CommandContext, parsed: ParsedOptions) =>
  Effect.gen(function* () {
    const input = readRemove(parsed);
    const node = yield* registered(context, input.name);
    const removal = {
      commandId: yield* commandIdentifier(input.commandId),
      expectedRevision: node.revision,
      name: node.name,
      purge: input.purge,
    };
    const preview = yield* required(
      operation(context.dependencies.previewRemoteNodeRemove)(removal),
    );
    return { preview, question: removeQuestion(node, input.purge), removal };
  });

const writeRemovePreview = (
  context: CommandContext,
  { preview, question, removal }: Effect.Success<ReturnType<typeof planRemove>>,
): number => {
  write(
    context,
    {
      command: "node.remote.remove.preview",
      result: { parameters: removal, preview },
    },
    `${question}\n`,
  );
  return 0;
};

/** `maia node remove <node>`: preview the removal, confirm, then uninstall. */
export const runNodeRemove = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  guarded(
    Effect.gen(function* () {
      const parsed = parseOptions(
        tokens,
        new Set(["--command-id"]),
        new Set(["--purge", ...CONFIRM_FLAGS]),
      );
      const requested = requestedTwoPhaseMode(parsed.flags);
      if (requested === "confirm-stdin")
        return yield* confirmPipedRemove(context);
      const { preview, question, removal } = yield* planRemove(context, parsed);
      if (requested === "dry-run")
        return writeRemovePreview(context, { preview, question, removal });
      const mode = requested ?? promptOrRefuse(context);
      if (!(yield* confirmed(context, question, mode)))
        return cancelled(context);
      const { inputDigest, proof } = preview;
      const proven = { inputDigest, proof, waitMs: WAIT_MS };
      return yield* finishRemove(context, { ...removal, ...proven });
    }),
    context,
  );

const failure = (error: unknown): ProtocolError => {
  if (error instanceof NodeCommandError || error instanceof LifecycleError)
    return error.error;
  const usage = error instanceof CliArgumentError;
  return {
    code: usage ? "invalid_argument" : "internal_error",
    message: usage ? error.message : "The node command failed.",
    retryable: false,
  };
};

/** A node leaf: it reports its failures and never throws them. */
const guarded = (
  program: Effect.Effect<number, unknown, Crypto.Crypto>,
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() => program).pipe(
    Effect.catch((error: unknown) =>
      Effect.sync(() => reportError(failure(error), context)),
    ),
  );

/** This machine's Node as `node start` and `node restart` drive it. */
const lifecycleOf = (context: CommandContext): LocalLifecycle => {
  const { listSessions, readStatus, shutdownNode, startLocalNode } =
    context.dependencies;
  if (shutdownNode === undefined || startLocalNode === undefined)
    throw new CliArgumentError("This CLI cannot start or stop a Node.");
  return {
    listSessions,
    ...(context.profile === undefined ? {} : { profile: context.profile }),
    readStatus,
    shutdownNode,
    startLocalNode,
  };
};

/**
 * `maia node start`: a running Node stays unchanged and the command says so;
 * otherwise it launches `maia-node` in the background and waits until the
 * Node answers ready.
 */
export const runNodeStart = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  guarded(
    Effect.gen(function* () {
      requireNoArguments(tokens, "Start");
      const { launched, status } = yield* ensureRunning(lifecycleOf(context));
      const result = { ...instanceOf(status), started: launched };
      writeSuccess({ command: "node.start", result }, context, () =>
        launched
          ? `Started the Node of profile ${status.profile} (instance ${status.instanceId}).\n`
          : `The Node of profile ${status.profile} is already running (instance ${status.instanceId}); nothing changed.\n`,
      );
      return 0;
    }),
    context,
  );

const plural = (count: number, noun: string): string =>
  `${String(count)} ${noun}${count === 1 ? "" : "s"}`;

const restartText = (preview: RestartPreview): string => {
  const head = `Restart the Node of profile ${preview.profile} (instance ${preview.instanceId}).\n`;
  if (preview.sessions.length === 0)
    return `${head}No Session is active; the restart cuts none.\n`;
  const rows = preview.sessions.map(
    ({ id, projectId, state }) => `  ${id}  ${state}  ${projectId}\n`,
  );
  return `${head}It cuts ${plural(preview.sessions.length, "active Session")}:\n${rows.join("")}`;
};

const isCutSession = (value: unknown): value is CutSession =>
  typeof value === "object" &&
  value !== null &&
  ["id", "projectId", "state"].every(
    (key) => typeof Reflect.get(value, key) === "string",
  );

/** The preview a person or a script piped back to `--confirm-stdin`. */
const pipedRestart = (piped: object): RestartPreview => {
  const instanceId: unknown = Reflect.get(piped, "instanceId");
  const profile: unknown = Reflect.get(piped, "profile");
  const sessions: unknown = Reflect.get(piped, "sessions");
  if (
    typeof instanceId !== "string" ||
    typeof profile !== "string" ||
    !Array.isArray(sessions) ||
    !sessions.every(isCutSession)
  )
    throw new CliArgumentError(
      "The piped preview is invalid; pipe the output of 'maia --json node restart --dry-run'.",
    );
  return { instanceId, profile, sessions };
};

/** Restarts the previewed Node and reports the new instance. */
const restarted = (context: CommandContext, preview: RestartPreview) =>
  Effect.map(restart(lifecycleOf(context), preview), (result) => {
    writeSuccess(
      { command: "node.restart", result },
      context,
      () =>
        `Restarted the Node of profile ${result.profile} (instance ${result.instanceId}); ${plural(result.sessionsCut, "Session")} cut.\n`,
    );
    return 0;
  });

/**
 * `maia node restart`: previews the Sessions a restart cuts, then needs a
 * confirmation: a person at a terminal, `--yes`, or the preview piped back to
 * `--confirm-stdin`. Without a person or a flag it refuses (exit 64); text
 * mode shows the preview first.
 */
export const runNodeRestart = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  guarded(
    Effect.gen(function* () {
      const parsed = parseOptions(tokens, new Set(), new Set(TWO_PHASE_FLAGS));
      requirePositionals(parsed.positionals, 0);
      const requested = requestedTwoPhaseMode(parsed.flags);
      if (requested === "confirm-stdin")
        return yield* restarted(
          context,
          pipedRestart(yield* readPipedPreview(context)),
        );
      const preview = yield* previewRestart(lifecycleOf(context));
      if (!context.json || requested === "dry-run")
        writeSuccess(
          { command: "node.restart.preview", result: preview },
          context,
          () => restartText(preview),
        );
      if (requested === "dry-run") return 0;
      return yield* confirmedRestart(context, preview, requested);
    }),
    context,
  );

/** A person at a terminal answers; `--yes` confirms; with neither the leaf refuses (exit 64). */
const confirmedRestart = (
  context: CommandContext,
  preview: RestartPreview,
  requested: TwoPhaseMode | undefined,
) =>
  Effect.gen(function* () {
    const mode = requested ?? promptOrRefuse(context);
    const question =
      preview.sessions.length === 0
        ? "Restart the Node?"
        : `Restart the Node and cut ${plural(preview.sessions.length, "Session")}?`;
    if (!(yield* confirmed(context, question, mode))) {
      context.io.stderr("Cancelled; nothing changed.\n");
      return 1;
    }
    return yield* restarted(context, preview);
  });

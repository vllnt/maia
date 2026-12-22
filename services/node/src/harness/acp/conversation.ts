import {
  type PermissionOption,
  type PermissionOptionKind,
  PROTOCOL_VERSION,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionModeState,
  type SessionNotification,
  type ToolCallContent,
  type ToolKind,
} from "@agentclientprotocol/sdk";
import { MAX_TURN_RESPONSE_BYTES, type SessionItem } from "@maiaos/protocol";
import {
  Deferred,
  Duration,
  Effect,
  FiberSet,
  type FileSystem,
  type Scope,
} from "effect";

import {
  makeNodeRuntimeError,
  makeProcessExitError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ManagedOrdinaryProcess,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/index.js";
import {
  type SessionItemSink,
  utf8Prefix,
} from "../../session/stream/index.js";
import type { AcpEntry } from "../acp-entry/index.js";
import type {
  ConversationPromptRun,
  ConversationSettlement,
  ExecutorSessionActivationInput,
  SessionConversation,
  WorkerApprovalAsk,
  WorkerApprovalOutcome,
  WorkerApprovals,
} from "../conversation/index.js";

import { type AcpPeer, connectAcpClient } from "./client.js";
import {
  acpLaunchRequest,
  acpTemporaryFolder,
  prepareAcpTemporaryFolder,
} from "./launch/index.js";
import { acpDarwinSeatbelt } from "./seatbelt.js";

/** What the Node gives the ACP adapter. */
export type AcpExecutorDependencies = {
  /** Where the agent's permission requests wait for a person; without it, Maia refuses them. */
  readonly approvals?: WorkerApprovals;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly manager: ProcessResourceManagerService;
  /** Platform override for read-mode qualification checks in tests. */
  readonly platform?: NodeJS.Platform;
  /** Paths the agent's tree must not read: the runtime directory and the auth file. */
  readonly readDenials?: readonly string[];
  /** The executable a person approved through `maia integration apply`. */
  readonly resolveExecutable: () => Effect.Effect<string, NodeRuntimeError>;
  /** How long the agent has to end a cancelled turn; `STOP_WINDOW` unless a test shortens it. */
  readonly stopWindow?: Duration.Duration;
};

/**
 * After an interrupt the agent has this long to end its turn; without that,
 * the turn's outcome stays unknown.
 */
const STOP_WINDOW = Duration.seconds(10);

/** The most open tool calls whose titles the adapter keeps until each one ends. */
const MAX_OPEN_TOOL_CALLS = 1024;

type Turn = {
  readonly cancelled: Deferred.Deferred<true>;
  readonly settled: Deferred.Deferred<ConversationSettlement, NodeRuntimeError>;
  /** The turn's text, cut at the turn response cap the Node stores. */
  text: string;
  textBytes: number;
  readonly turnId: string;
};

type State = {
  closing: boolean;
  messages: number;
  model?: string;
  /** Latest mode observed on `current_mode_update` or `config_option_update` (F2). */
  observedMode?: string;
  /** The turn whose `session/prompt` has not returned, which may outlive its settlement past the stop window. */
  prompting?: Turn;
  /** Armed after `confirmReadMode` verifies the read mode (F2). */
  readModeArmed: boolean;
  sessionId?: string;
  readonly titles: Map<string, string>;
  turn?: Turn;
};

type Fatal = Deferred.Deferred<never, NodeRuntimeError>;

type Channel = {
  readonly entry: AcpEntry;
  readonly fatal: Fatal;
  readonly fork: (effect: Effect.Effect<unknown>) => Effect.Effect<void>;
  readonly items?: SessionItemSink;
  readonly peer: AcpPeer;
  readonly sessionId: string;
  readonly signedIn: OpenInput["signedIn"];
  readonly state: State;
  readonly stopWindow: Duration.Duration;
};

type OpenInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly dependencies: AcpExecutorDependencies;
  readonly entry: AcpEntry;
  readonly items?: SessionItemSink;
  /** Records whether the CLI answered as signed in, so a create can refuse with the reason. */
  readonly signedIn: (signedIn: boolean) => Effect.Effect<void>;
};

const untilFatal = <TValue>(
  fatal: Fatal,
  effect: Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.raceFirst(effect, Deferred.await(fatal));

const contentText = (content: null | readonly ToolCallContent[] | undefined) =>
  (content ?? [])
    .flatMap((part) =>
      part.type === "content" && part.content.type === "text"
        ? [part.content.text]
        : [],
    )
    .join("\n");

const toolItem = (
  name: string,
  content?: null | readonly ToolCallContent[],
): SessionItem => {
  const output = contentText(content);
  return { kind: "tool_call", name, ...(output === "" ? {} : { output }) };
};

type Update = SessionNotification["update"];

/** Reports a tool call the agent starts, and the end of one it finishes. */
const reportTool = (
  state: State,
  items: SessionItemSink | undefined,
  update: Update,
) => {
  if (update.sessionUpdate === "tool_call") {
    if (state.titles.size < MAX_OPEN_TOOL_CALLS)
      state.titles.set(update.toolCallId, update.title);
    items?.itemStarted({
      item: toolItem(update.title),
      key: update.toolCallId,
    });
    return;
  }
  if (update.sessionUpdate !== "tool_call_update") return;
  const { content, status, title, toolCallId } = update;
  if (status !== "completed" && status !== "failed") return;
  const name = title ?? state.titles.get(toolCallId) ?? "tool";
  state.titles.delete(toolCallId);
  items?.itemCompleted({
    item: toolItem(name, content),
    key: toolCallId,
    status,
  });
};

/** Adds a chunk to the turn's text until it reaches the turn response cap. */
const appendText = (turn: Turn, chunk: string) => {
  if (turn.textBytes >= MAX_TURN_RESPONSE_BYTES) return;
  turn.textBytes += Buffer.byteLength(chunk, "utf8");
  turn.text =
    turn.textBytes > MAX_TURN_RESPONSE_BYTES
      ? utf8Prefix(turn.text + chunk, MAX_TURN_RESPONSE_BYTES)
      : turn.text + chunk;
};

/** Why a Session refuses an entry with no mode that keeps a reading Session from changing anything. */
const readModeRefusal = (entry: AcpEntry): NodeRuntimeError =>
  makeNodeRuntimeError(
    "command_not_implemented",
    `The ${entry.id} executor cannot keep a reading Session read-only, so it runs no Session.`,
  );

/** Refuses an entry without OS-level workspace immutability and verified read mode (F1). */
export const requireAcpReadMode = (
  entry: AcpEntry,
  platform: NodeJS.Platform = process.platform,
): Effect.Effect<void, NodeRuntimeError> => {
  if (entry.readMode === "unenforced")
    return Effect.fail(readModeRefusal(entry));
  return entry.readMode.enforcedPlatforms.includes(platform)
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `The ${entry.id} executor cannot enforce an OS-level read-only workspace on ${platform}, so it runs no Session.`,
        ),
      );
};

/** Why a Session fails when the agent does not hold the entry's read mode. */
const readModeFailure = (entry: AcpEntry, modeId: string, reason: string) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The ${entry.id} executor did not confirm its read mode '${modeId}' (${reason}), so Maia ends the Session.`,
  );

type Updates = {
  readonly entry: AcpEntry;
  readonly fatal: Fatal;
  readonly items?: SessionItemSink;
  readonly state: State;
};

/** An agent that leaves the entry's read mode fails the conversation and its turn. */
const onModeChange = (
  { entry, fatal, state }: Updates,
  currentModeId: string,
) =>
  entry.readMode === "unenforced" || currentModeId === entry.readMode.modeId
    ? Effect.void
    : failOnEnd(
        state,
        fatal,
        readModeFailure(
          entry,
          entry.readMode.modeId,
          `it switched to '${currentModeId}'`,
        ),
      );

/**
 * Maps one `session/update` of the running turn onto the turn's text and the
 * Session item stream. A loaded session replays its history before any
 * turn, and the adapter counts none of that replay as new.
 */
const onUpdate =
  (updates: Updates) =>
  ({ sessionId, update }: SessionNotification): Effect.Effect<void> =>
    Effect.suspend(() => {
      const { entry, items, state } = updates;
      if (sessionId !== state.sessionId) return Effect.void;
      if (
        update.sessionUpdate === "current_mode_update" ||
        update.sessionUpdate === "config_option_update"
      ) {
        const mode =
          update.sessionUpdate === "current_mode_update"
            ? update.currentModeId
            : modeOptionValue(entry, update.configOptions);
        if (mode === undefined) return Effect.void;
        state.observedMode = mode;
        return state.readModeArmed ? onModeChange(updates, mode) : Effect.void;
      }
      const { turn } = state;
      if (turn === undefined) return Effect.void;
      if (
        update.sessionUpdate === "agent_message_chunk" &&
        update.content.type === "text"
      )
        appendText(turn, update.content.text);
      reportTool(state, items, update);
      return Effect.void;
    });

const approvalKind = (
  kind: null | ToolKind | undefined,
): WorkerApprovalAsk["kind"] => {
  if (kind === "execute") return "command";
  return kind === "edit" || kind === "delete" || kind === "move"
    ? "file_change"
    : "tool";
};

const optionOf = (
  options: readonly PermissionOption[],
  kinds: readonly PermissionOptionKind[],
) => kinds.flatMap((kind) => options.filter((option) => option.kind === kind));

const CANCELLED: RequestPermissionResponse = {
  outcome: { outcome: "cancelled" },
};

/**
 * The option a person's decision selects. Approvals select `allow_once` alone
 * and refuse `allow_always` until proved Session-local (F4); denials select a
 * reject. Without a matching option the adapter cancels the request.
 */
export const permissionResponse = (
  options: readonly PermissionOption[],
  outcome: WorkerApprovalOutcome,
): RequestPermissionResponse => {
  const chosen =
    outcome.decision === "approve"
      ? optionOf(options, ["allow_once"])[0]
      : optionOf(options, ["reject_once", "reject_always"])[0];
  return chosen === undefined
    ? CANCELLED
    : { outcome: { optionId: chosen.optionId, outcome: "selected" } };
};

const NO_ONE: WorkerApprovalOutcome = {
  decision: "deny",
  reason: "No person can answer here.",
};

/**
 * The tool kinds that change nothing. Every ACP Session reads, so the
 * adapter refuses a request of any other kind, or of none, without asking
 * anyone: an agent in its read mode may still ask to edit or run a command
 * (ACP-2). Seatbelt stays the boundary; this keeps such asks from a person.
 * A person decides each ask of these kinds, and Maia approves none itself.
 */
const READ_ONLY_KINDS: ReadonlySet<null | ToolKind | undefined> = new Set([
  "fetch",
  "read",
  "search",
  "think",
]);

const READING: WorkerApprovalOutcome = {
  decision: "deny",
  reason: "A reading Session changes nothing.",
};

const summaryOf = ({ toolCall }: RequestPermissionRequest): string => {
  const title =
    toolCall.title ?? toolCall.name ?? "The agent asks to use a tool.";
  return toolCall.rawInput === undefined
    ? title
    : `${title}\n${JSON.stringify(toolCall.rawInput, undefined, 2)}`;
};

type Asker = Pick<OpenInput, "activation" | "entry" | "items"> & {
  readonly approvals?: WorkerApprovals;
};

/** The request as a person reads it. Suppresses "Always in this Session" (F4). */
const askOf = (
  { activation, entry }: Asker,
  request: RequestPermissionRequest,
  turnId: string,
): WorkerApprovalAsk => ({
  executor: entry.id,
  forSessionOffered: false,
  kind: approvalKind(request.toolCall.kind),
  reason: `${entry.label} asks before it uses a tool.`,
  sessionId: activation.sessionId,
  summary: summaryOf(request),
  turnId,
  workspaceId: activation.workspaceId,
});

/**
 * Holds one permission request to read for a person and refuses any
 * other. Interrupting the turn cancels the request, as ACP asks of a client.
 */
const onPermission =
  (state: State, asker: Asker) =>
  (
    request: RequestPermissionRequest,
  ): Effect.Effect<RequestPermissionResponse> =>
    Effect.suspend(() => {
      if (!READ_ONLY_KINDS.has(request.toolCall.kind))
        return Effect.succeed(permissionResponse(request.options, READING));
      const { turn } = state;
      const { approvals, items } = asker;
      if (approvals === undefined || turn === undefined)
        return Effect.succeed(permissionResponse(request.options, NO_ONE));
      return Effect.raceFirst(
        Effect.map(
          approvals.ask(askOf(asker, request, turn.turnId), items),
          (outcome) => permissionResponse(request.options, outcome),
        ),
        Effect.as(Deferred.await(turn.cancelled), CANCELLED),
      );
    });

const reportMessage = (channel: Channel, text: string) => {
  const { items, state } = channel;
  if (items === undefined || text === "") return;
  state.messages += 1;
  const key = `message-${String(state.messages)}`;
  const item: SessionItem = { kind: "message", role: "assistant", text };
  items.itemStarted({ item, key });
  items.itemCompleted({ item, key, status: "completed" });
};

/** Names the step that signs the CLI in, for a refusal the CLI gave for lack of a sign-in. */
const signInError = (entry: AcpEntry) => (error: NodeRuntimeError) =>
  error.code === "authentication_failed"
    ? makeNodeRuntimeError(
        "authentication_failed",
        `The ${entry.label} CLI is not signed in on this node: ${entry.signInStep}.`,
      )
    : error;

const endTurn = (
  channel: Channel,
  turn: Turn,
  result: { readonly error: NodeRuntimeError } | { readonly text: string },
) =>
  Effect.suspend(() => {
    if (Deferred.isDoneUnsafe(turn.settled)) return Effect.void;
    if (channel.state.turn === turn) channel.state.turn = undefined;
    channel.state.titles.clear();
    if ("error" in result)
      return Deferred.fail(turn.settled, result.error).pipe(Effect.asVoid);
    reportMessage(channel, result.text);
    const { model } = channel.state;
    return Deferred.succeed(turn.settled, {
      ...(model === undefined ? {} : { model }),
      responseText: result.text,
    }).pipe(Effect.asVoid);
  });

const beginTurn = (channel: Channel, turnId: string) =>
  Effect.gen(function* () {
    const { prompting, turn: running } = channel.state;
    if (running !== undefined || prompting !== undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "already_running",
          running === undefined
            ? `The ${channel.entry.id} executor's previous turn has not returned yet; stopping the Session clears it.`
            : `The ${channel.entry.id} executor is already running a turn.`,
        ),
      );
    const turn: Turn = {
      cancelled: yield* Deferred.make<true>(),
      settled: yield* Deferred.make<ConversationSettlement, NodeRuntimeError>(),
      text: "",
      textBytes: 0,
      turnId,
    };
    channel.state.turn = turn;
    channel.state.prompting = turn;
    return turn;
  });

const stopReasonError = (entry: AcpEntry, stopReason: string) =>
  makeNodeRuntimeError(
    "transport_failed",
    stopReason === "cancelled"
      ? `The ${entry.label} CLI cancelled the turn.`
      : `The ${entry.label} CLI stopped the turn (${stopReason}).`,
  );

const failPrompt = (channel: Channel, turn: Turn, error: NodeRuntimeError) =>
  (error.code === "authentication_failed"
    ? channel.signedIn(false)
    : Effect.void
  ).pipe(
    Effect.andThen(
      endTurn(channel, turn, { error: signInError(channel.entry)(error) }),
    ),
  );

const runPrompt = (channel: Channel, turn: Turn, message: string) =>
  channel.peer
    .request("session/prompt", {
      prompt: [{ text: message, type: "text" }],
      sessionId: channel.sessionId,
    })
    .pipe(
      Effect.matchEffect({
        onFailure: (error) => failPrompt(channel, turn, error),
        onSuccess: ({ stopReason }) =>
          endTurn(
            channel,
            turn,
            stopReason === "end_turn"
              ? { text: turn.text }
              : { error: stopReasonError(channel.entry, stopReason) },
          ),
      }),
      Effect.ensuring(
        Effect.sync(() => {
          if (channel.state.prompting === turn)
            channel.state.prompting = undefined;
        }),
      ),
    );

/** A steer through the entry's extension; none for an entry without one. */
const steerOf = ({ entry, peer, sessionId }: Channel) => {
  const { steer } = entry;
  return steer === undefined
    ? {}
    : {
        steer: (text: string) =>
          peer
            .requestExtension(steer.method, { sessionId, text })
            .pipe(Effect.asVoid),
      };
};

/**
 * After an interrupt the agent has the stop window to end its turn, which
 * then settles as the agent ended it. Without that, the turn fails with its
 * outcome unknown.
 */
const awaitStop = (channel: Channel, turn: Turn) =>
  Deferred.await(turn.settled).pipe(
    Effect.ignore,
    Effect.timeoutOption(channel.stopWindow),
    Effect.flatMap((ended) =>
      ended._tag === "Some"
        ? Effect.void
        : endTurn(channel, turn, {
            error: makeNodeRuntimeError(
              "deadline_exceeded",
              `The ${channel.entry.label} CLI did not confirm it stopped the turn.`,
            ),
          }),
    ),
  );

/** One turn: the prompt runs on its own fiber; an interrupt sends `session/cancel`. */
const promptRun = (
  channel: Channel,
  input: {
    readonly message: string;
    readonly requestId: string;
    readonly turnId: string;
  },
) =>
  Effect.gen(function* () {
    const turn = yield* beginTurn(channel, input.turnId);
    yield* channel.fork(runPrompt(channel, turn, input.message));
    const run: ConversationPromptRun = {
      interrupt: Deferred.succeed(turn.cancelled, true).pipe(
        Effect.andThen(channel.fork(awaitStop(channel, turn))),
        Effect.andThen(channel.peer.notifyCancel(channel.sessionId)),
      ),
      requestId: input.requestId,
      settled: untilFatal(channel.fatal, Deferred.await(turn.settled)),
      ...steerOf(channel),
    };
    return run;
  });

/** A process or connection that ends while Maia holds the conversation fails it and its turn. */
const failOnEnd = (state: State, fatal: Fatal, error: NodeRuntimeError) =>
  Effect.suspend(() => {
    if (state.closing) return Effect.void;
    const { turn } = state;
    state.turn = undefined;
    return Deferred.fail(fatal, error).pipe(
      Effect.andThen(
        turn === undefined ? Effect.void : Deferred.fail(turn.settled, error),
      ),
      Effect.asVoid,
    );
  });

type OpenedSession = {
  readonly configOptions?: null | readonly SessionConfigOption[];
  readonly modes?: null | SessionModeState;
  readonly sessionId: string;
};

/** Starts a new ACP session, or loads the recorded one on a resume. */
const openSession = (
  peer: AcpPeer,
  { activation: { request, workingDirectory }, entry }: OpenInput,
  loadSession: boolean,
): Effect.Effect<OpenedSession, NodeRuntimeError> => {
  if (request.kind === "start")
    return peer.request("session/new", {
      cwd: workingDirectory,
      mcpServers: [],
    });
  if (!entry.resume || !loadSession)
    return Effect.fail(
      makeNodeRuntimeError(
        entry.resume ? "native_resume_unavailable" : "configuration_invalid",
        `The ${entry.label} CLI cannot load a recorded session, so this Session cannot resume.`,
      ),
    );
  return Effect.map(
    peer.request("session/load", {
      cwd: workingDirectory,
      mcpServers: [],
      sessionId: request.runtimeSessionId,
    }),
    ({ configOptions, modes }) => ({
      configOptions,
      modes,
      sessionId: request.runtimeSessionId,
    }),
  );
};

type ReadModeCheck = OpenedSession & { readonly state: State };

const observedMode = (state: State): string | undefined => state.observedMode;

type ConfigModeSpec = {
  readonly configId: string;
  readonly modeId: string;
  readonly options: readonly SessionConfigOption[];
  readonly sessionId: string;
  readonly state: State;
};

const confirmConfigReadMode = (
  peer: AcpPeer,
  entry: AcpEntry,
  { configId, modeId, options, sessionId, state }: ConfigModeSpec,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.gen(function* () {
    state.observedMode = undefined;
    yield* setSelectOption(peer, sessionId, {
      configId,
      force: true,
      label: `The ${entry.id} executor read mode`,
      options,
      value: modeId,
    }).pipe(Effect.mapError((e) => readModeFailure(entry, modeId, e.message)));
    const seen = observedMode(state);
    if (seen !== undefined && seen !== modeId)
      return yield* Effect.fail(
        readModeFailure(entry, modeId, `it switched to '${seen}'`),
      );
  });

const confirmLegacyReadMode = (
  peer: AcpPeer,
  entry: AcpEntry,
  {
    modeId,
    sessionId,
    state,
  }: {
    readonly modeId: string;
    readonly sessionId: string;
    readonly state: State;
  },
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.gen(function* () {
    state.observedMode = undefined;
    yield* peer
      .request("session/set_mode", { modeId, sessionId })
      .pipe(Effect.mapError((e) => readModeFailure(entry, modeId, e.message)));
    if (observedMode(state) !== modeId)
      return yield* Effect.fail(
        readModeFailure(entry, modeId, "the agent did not confirm the mode"),
      );
  });

const readModeHeld = (
  entry: AcpEntry,
  modeId: string,
  { configOptions, modes, state }: ReadModeCheck,
): boolean => {
  const configMode = modeOptionValue(entry, configOptions);
  const current = state.observedMode ?? configMode ?? modes?.currentModeId;
  return (
    current === modeId &&
    (configMode === undefined || configMode === modeId) &&
    (modes?.currentModeId === undefined || modes.currentModeId === modeId)
  );
};

const offersConfigMode = (
  entry: AcpEntry,
  modeId: string,
  options: ReadModeCheck["configOptions"],
): options is readonly SessionConfigOption[] => {
  const id = entry.configOptions?.modeId;
  return (
    id !== undefined &&
    Array.isArray(options) &&
    selectOf(options, (o) => o.id === id)?.values.includes(modeId) === true
  );
};

/**
 * Verifies the session holds the entry's read mode across both config-option
 * and legacy mode channels, deciding from the latest observed mode and
 * requiring confirmation before arming the mode watcher (F1, F2).
 */
const confirmReadMode = (
  peer: AcpPeer,
  entry: AcpEntry,
  check: ReadModeCheck,
): Effect.Effect<void, NodeRuntimeError> => {
  if (entry.readMode === "unenforced")
    return Effect.fail(readModeRefusal(entry));
  const { modeId } = entry.readMode;
  const { configOptions, modes, sessionId, state } = check;
  const hasConfig = offersConfigMode(entry, modeId, configOptions);
  const hasLegacy =
    modes?.availableModes.some(({ id }) => id === modeId) === true;
  if (!hasConfig && !hasLegacy)
    return Effect.fail(
      readModeFailure(entry, modeId, "the agent does not offer it"),
    );
  if (readModeHeld(entry, modeId, check)) return Effect.void;
  if (hasConfig && entry.configOptions?.modeId !== undefined)
    return confirmConfigReadMode(peer, entry, {
      configId: entry.configOptions.modeId,
      modeId,
      options: configOptions,
      sessionId,
      state,
    });
  return confirmLegacyReadMode(peer, entry, { modeId, sessionId, state });
};

/** `initialize`, offering no file system or terminal, on the protocol version Maia speaks. */
const initialize = Effect.fn("Acp.initialize")(function* (
  peer: AcpPeer,
  entry: AcpEntry,
) {
  const initialized = yield* peer.request("initialize", {
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
    protocolVersion: PROTOCOL_VERSION,
  });
  if (initialized.protocolVersion === PROTOCOL_VERSION) return initialized;
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "configuration_invalid",
      `The ${entry.label} CLI speaks ACP version ${String(initialized.protocolVersion)}; Maia speaks ${String(PROTOCOL_VERSION)}.`,
    ),
  );
});

/** The entry's `authenticate` call: the CLI reads its own cached credentials. */
const authenticate = (peer: AcpPeer, { authentication }: AcpEntry) =>
  authentication === undefined
    ? Effect.void
    : peer
        .request("authenticate", {
          methodId: authentication.methodId,
          ...(authentication.meta === undefined
            ? {}
            : { ["_meta"]: { ...authentication.meta } }),
        })
        .pipe(Effect.asVoid);

/** `initialize`, the entry's `authenticate`, then the session. */
const handshake = Effect.fn("Acp.handshake")(function* (
  peer: AcpPeer,
  input: OpenInput,
) {
  const initialized = yield* initialize(peer, input.entry);
  yield* authenticate(peer, input.entry);
  const opened = yield* openSession(
    peer,
    input,
    initialized.agentCapabilities?.loadSession === true,
  );
  const version = initialized.agentInfo?.version;
  return { opened, ...(version === undefined ? {} : { version }) };
});

/** The launch request; on macOS, under the Seatbelt profile of its worktree and read denials (ACP-2). */
const launchRequestOf = (
  { activation, dependencies, entry }: OpenInput,
  executable: string,
  temporary: string,
): Effect.Effect<ProcessResourceLaunchRequest, NodeRuntimeError> => {
  const request = acpLaunchRequest({
    activation,
    base: dependencies.environment,
    entry,
    executable,
    ...(dependencies.readDenials === undefined
      ? {}
      : { readDenials: dependencies.readDenials }),
    temporary,
  });
  return (dependencies.platform ?? process.platform) === "darwin"
    ? Effect.map(
        acpDarwinSeatbelt(
          dependencies.fileSystem,
          request.workingDirectory,
          request.readDenials ?? [],
        ),
        (darwinSeatbelt) => ({ ...request, darwinSeatbelt }),
      )
    : Effect.succeed(request);
};

/** Launches the approved executable through the process manager, for an entry that declares a read mode. */
const launch = Effect.fn("Acp.launch")(function* (input: OpenInput) {
  const { activation, dependencies, entry } = input;
  yield* requireAcpReadMode(entry, dependencies.platform);
  const executable = yield* dependencies.resolveExecutable();
  const temporary = acpTemporaryFolder(entry, activation);
  yield* prepareAcpTemporaryFolder(dependencies.fileSystem, temporary);
  const spawned = yield* dependencies.manager.spawn(
    yield* launchRequestOf(input, executable, temporary),
  );
  if (spawned.control !== "process" || spawned.standardInput === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        `The ${entry.id} executor process has no piped input.`,
      ),
    );
  return { spawned, standardInput: spawned.standardInput };
});

/** The SDK connection on the process's stdio, with the adapter's handlers. */
const connect = (
  input: OpenInput,
  { fatal, state }: Pick<Updates, "fatal" | "state">,
  { spawned, standardInput }: Effect.Success<ReturnType<typeof launch>>,
) => {
  const { activation, dependencies, entry, items } = input;
  return connectAcpClient(
    { input: standardInput, output: spawned.standardOutput },
    {
      permission: onPermission(state, {
        activation,
        entry,
        ...(dependencies.approvals === undefined
          ? {}
          : { approvals: dependencies.approvals }),
        ...(items === undefined ? {} : { items }),
      }),
      update: onUpdate({
        entry,
        fatal,
        ...(items === undefined ? {} : { items }),
        state,
      }),
    },
  );
};

/** Fails the conversation when the process exits or the connection closes, unless Maia closes it. */
const supervise = Effect.fn("Acp.supervise")(function* (
  input: {
    readonly entry: AcpEntry;
    readonly fatal: Fatal;
    readonly state: State;
  },
  spawned: ManagedOrdinaryProcess,
  peer: AcpPeer,
) {
  const { entry, fatal, state } = input;
  const ended = (message: string) =>
    failOnEnd(state, fatal, makeProcessExitError(message));
  yield* spawned.exit.pipe(
    Effect.andThen(ended(`The ${entry.id} executor process exited.`)),
    Effect.catch((error) => failOnEnd(state, fatal, error)),
    Effect.forkScoped,
  );
  yield* peer.closed.pipe(
    Effect.andThen(ended(`The ${entry.id} executor closed its connection.`)),
    Effect.forkScoped,
  );
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      state.closing = true;
    }),
  );
});

/** The handshake, recording whether the CLI answered as signed in. */
const openWithSignIn = (peer: AcpPeer, input: OpenInput, fatal: Fatal) =>
  untilFatal(fatal, handshake(peer, input)).pipe(
    Effect.tapError((error) =>
      error.code === "authentication_failed"
        ? input.signedIn(false)
        : Effect.void,
    ),
    Effect.mapError(signInError(input.entry)),
    Effect.tap(() => input.signedIn(true)),
  );

const configInvalid = (message: string) =>
  makeNodeRuntimeError("configuration_invalid", message);

const selectOf = (
  options: null | readonly SessionConfigOption[] | undefined,
  match: (o: SessionConfigOption) => boolean,
) => {
  const found = options?.find((o) => o.type === "select" && match(o));
  if (found?.type !== "select") return;
  const values = found.options.flatMap((o) =>
    "options" in o ? o.options.map((n) => n.value) : [o.value],
  );
  return { currentValue: found.currentValue, values };
};

const modeOptionValue = (
  entry: AcpEntry,
  options: null | readonly SessionConfigOption[] | undefined,
) => {
  const id = entry.configOptions?.modeId;
  return selectOf(
    options,
    (o) => (id !== undefined && o.id === id) || o.category === "mode",
  )?.currentValue;
};

type SelectOptionSpec = {
  readonly configId: string;
  readonly force?: boolean;
  readonly label: string;
  readonly options: readonly SessionConfigOption[];
  readonly value: string;
};

const setSelectOption = (
  peer: AcpPeer,
  sessionId: string,
  { configId, force, label, options, value }: SelectOptionSpec,
): Effect.Effect<readonly SessionConfigOption[], NodeRuntimeError> =>
  Effect.gen(function* () {
    const current = selectOf(options, (o) => o.id === configId);
    if (!current?.values.includes(value))
      return yield* Effect.fail(
        configInvalid(`${label} does not offer '${value}'.`),
      );
    if (force !== true && current.currentValue === value) return options;
    const { configOptions } = yield* peer
      .request("session/set_config_option", { configId, sessionId, value })
      .pipe(
        Effect.mapError((error) =>
          error.code === "authentication_failed"
            ? error
            : configInvalid(`${label} refused '${value}': ${error.message}`),
        ),
      );
    if (
      selectOf(configOptions, (o) => o.id === configId)?.currentValue !== value
    )
      return yield* Effect.fail(
        configInvalid(`${label} did not confirm '${value}'.`),
      );
    return configOptions;
  });

const applyOptionStep =
  (peer: AcpPeer, entryId: string, sessionId: string) =>
  (
    options: readonly SessionConfigOption[],
    [kind, configId, value]: readonly [
      "effort" | "model",
      string | undefined,
      string | undefined,
    ],
  ): Effect.Effect<readonly SessionConfigOption[], NodeRuntimeError> => {
    if (value === undefined) return Effect.succeed(options);
    if (configId === undefined)
      return Effect.fail(
        configInvalid(`The ${entryId} executor has no ACP ${kind} option.`),
      );
    return setSelectOption(peer, sessionId, {
      configId,
      label: `The ${entryId} executor ${kind}`,
      options,
      value,
    });
  };

const applyConfigOptions = (
  peer: AcpPeer,
  { activation: { executor }, entry }: OpenInput,
  opened: OpenedSession,
) => {
  const cfg = entry.configOptions;
  const step = applyOptionStep(peer, entry.id, opened.sessionId);
  return step(opened.configOptions ?? [], [
    "model",
    cfg?.modelId,
    executor.model,
  ]).pipe(
    Effect.flatMap((options) =>
      step(options, ["effort", cfg?.effortId, executor.effort]),
    ),
    Effect.map((options) => {
      const id = cfg?.modelId;
      const model =
        id === undefined
          ? undefined
          : selectOf(options, (o) => o.id === id)?.currentValue;
      return {
        configOptions: options,
        ...(model === undefined ? {} : { model }),
      };
    }),
  );
};

/** The handshake, requested model/effort config options, then the entry's read mode. */
const openInReadMode = Effect.fn("Acp.openInReadMode")(function* (
  peer: AcpPeer,
  input: OpenInput,
  { fatal, state }: Pick<Updates, "fatal" | "state">,
) {
  const handshaken = yield* openWithSignIn(peer, input, fatal);
  state.sessionId = handshaken.opened.sessionId;
  const configured = yield* untilFatal(
    fatal,
    applyConfigOptions(peer, input, handshaken.opened),
  );
  if (configured.model !== undefined) state.model = configured.model;
  yield* untilFatal(
    fatal,
    confirmReadMode(peer, input.entry, {
      ...handshaken.opened,
      configOptions: configured.configOptions,
      state,
    }),
  );
  state.readModeArmed = true;
  return handshaken;
});

/** The conversation the scheduler drives, bound to the open ACP session. */
const conversationOf = (
  channel: Channel,
  version: string | undefined,
): SessionConversation => ({
  binding: {
    runtimeSessionId: channel.sessionId,
    runtimeThreadId: channel.sessionId,
  },
  ...(version === undefined ? {} : { executableVersion: version }),
  failure: Deferred.await(channel.fatal),
  prompt: (turn) => promptRun(channel, turn),
});

/** Scope finalizers discard cleanup outcomes; a native-resume handoff requires positive proof. */
const cleanupResumeRefusal = Effect.fn("Acp.cleanupResumeRefusal")(function* (
  spawned: ManagedOrdinaryProcess,
  state: State,
  error: NodeRuntimeError,
) {
  if (error.code !== "native_resume_unavailable")
    return yield* Effect.fail(error);
  state.closing = true;
  const cleanup = yield* spawned.terminate;
  return yield* Effect.fail(
    cleanup.state === "clean"
      ? error
      : makeNodeRuntimeError(
          "resource_cleanup_failed",
          "The ACP agent could not prove cleanup after refusing native resume.",
        ),
  );
});

const initialState = (): State => ({
  closing: false,
  messages: 0,
  readModeArmed: false,
  titles: new Map(),
});

/**
 * One Session's conversation with an ACP agent: Maia launches the approved
 * executable, speaks ACP over its stdio through the official SDK, sends each
 * turn as `session/prompt`, holds every permission request for a person,
 * cancels on interrupt and loads the recorded session on a resume.
 */
export const openAcpConversation = Effect.fn("Acp.open")(function* (
  input: OpenInput,
): Effect.fn.Return<SessionConversation, NodeRuntimeError, Scope.Scope> {
  const launched = yield* launch(input);
  const state = initialState();
  const fatal = yield* Deferred.make<never, NodeRuntimeError>();
  const runFork = yield* FiberSet.makeRuntime();
  const updates = { entry: input.entry, fatal, state };
  const peer = yield* connect(input, updates, launched);
  yield* supervise(updates, launched.spawned, peer);
  const open = yield* openInReadMode(peer, input, { fatal, state }).pipe(
    Effect.catch((error) =>
      cleanupResumeRefusal(launched.spawned, state, error),
    ),
  );
  return conversationOf(
    {
      entry: input.entry,
      fatal,
      fork: (effect) => Effect.sync(() => runFork(effect)),
      ...(input.items === undefined ? {} : { items: input.items }),
      peer,
      sessionId: open.opened.sessionId,
      signedIn: input.signedIn,
      state,
      stopWindow: input.dependencies.stopWindow ?? STOP_WINDOW,
    },
    open.version,
  );
});

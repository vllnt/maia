import type {
  SessionConfigOption,
  SessionModeState,
  SessionNotification,
  ToolCallContent,
} from "@agentclientprotocol/sdk";
import type { SessionItem } from "@maiaos/protocol";
import { Deferred, Duration, Effect, type FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../../runtime/process/resource/index.js";
import type { SessionItemSink } from "../../../session/stream/index.js";
import type { AcpEntry } from "../../acp-entry/index.js";
import type {
  ConversationSettlement,
  ExecutorSessionActivationInput,
  WorkerApprovals,
} from "../../conversation/index.js";

import type { AcpPeer } from "./client.js";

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
export const STOP_WINDOW = Duration.seconds(10);

/** The most open tool calls whose titles the adapter keeps until each one ends. */
export const MAX_OPEN_TOOL_CALLS = 1024;

export type Turn = {
  readonly cancelled: Deferred.Deferred<true>;
  readonly settled: Deferred.Deferred<ConversationSettlement, NodeRuntimeError>;
  /** The turn's text, cut at the turn response cap the Node stores. */
  text: string;
  textBytes: number;
  readonly turnId: string;
};

export type State = {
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

export type Fatal = Deferred.Deferred<never, NodeRuntimeError>;

export type Channel = {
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

export type OpenInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly dependencies: AcpExecutorDependencies;
  readonly entry: AcpEntry;
  readonly items?: SessionItemSink;
  /** Records whether the CLI answered as signed in, so a create can refuse with the reason. */
  readonly signedIn: (signedIn: boolean) => Effect.Effect<void>;
};

export const untilFatal = <TValue>(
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

export const toolItem = (
  name: string,
  content?: null | readonly ToolCallContent[],
): SessionItem => {
  const output = contentText(content);
  return { kind: "tool_call", name, ...(output === "" ? {} : { output }) };
};

export type Update = SessionNotification["update"];

/** A process or connection that ends while Maia holds the conversation fails it and its turn. */
export const failOnEnd = (
  state: State,
  fatal: Fatal,
  error: NodeRuntimeError,
) =>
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

export type OpenedSession = {
  readonly configOptions?: null | readonly SessionConfigOption[];
  readonly modes?: null | SessionModeState;
  readonly sessionId: string;
};

/** Starts a new ACP session, or loads the recorded one on a resume. */
export const openSession = (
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

export const observedMode = (state: State): string | undefined =>
  state.observedMode;

const configInvalid = (message: string) =>
  makeNodeRuntimeError("configuration_invalid", message);

export const selectOf = (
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

export const modeOptionValue = (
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

export const setSelectOption = (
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

export const applyConfigOptions = (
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

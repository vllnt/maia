import * as Protocol from "@maiaos/protocol";
import {
  Clock,
  Duration,
  Effect,
  Option,
  PubSub,
  type Semaphore,
} from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import * as StreamText from "../../session/stream/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";

import type {
  LiveTerminalOutputEvent,
  LiveTerminalOutputService,
  LiveTerminalOutputSnapshot,
} from "./output.js";

export type LiveTerminalWaitContext = {
  readonly database: Pick<NodeDatabaseResource, "showTerminal">;
  readonly output: LiveTerminalOutputService;
  readonly waitAdmission: Semaphore.Semaphore;
};

type WaitState = {
  cursor: bigint;
  readonly deadlineMs: number;
  gap: Protocol.TerminalWaitResult["gap"];
  readonly matcher?: (text: string) => boolean;
  readonly parameters: Protocol.TerminalWaitParameters;
  quietAtMs: number;
  readonly quietMs: number;
  readonly subscription: PubSub.Subscription<LiveTerminalOutputEvent>;
  readonly terminal: Protocol.Terminal;
  readonly window: ReturnType<typeof makeWindow>;
};

const makeWindow = () => {
  const decoder = new TextDecoder("utf-8");
  const cap = Protocol.MAX_TERMINAL_WAIT_EXCERPT_BYTES;
  let carry = "";
  let text = "";
  return {
    excerpt: (flush = false) =>
      StreamText.utf8Suffix(
        flush
          ? `${text}${StreamText.sanitizeStreamText(carry + decoder.decode())}`
          : text,
        cap,
      ),
    push: (bytes: Uint8Array) => {
      const split = StreamText.splitOpenSequence(
        `${carry}${decoder.decode(bytes, { stream: true })}`,
      );
      carry = split.carry;
      if (split.complete.length > 0)
        text = StreamText.utf8Suffix(
          `${text}${StreamText.sanitizeStreamText(split.complete)}`,
          cap * 4,
        );
    },
    text: () => text,
  };
};

const finishWait = (
  state: WaitState,
  reason: Protocol.TerminalWaitResult["reason"],
  ended?: Protocol.Terminal,
) => {
  const exit =
    reason === "exit" && ended !== undefined && "exit" in ended
      ? ended.exit
      : undefined;
  return Protocol.terminalWaitResultSchema.parse({
    cursor: state.cursor.toString(),
    excerpt: state.window.excerpt(reason !== "pattern"),
    ...(exit?.code === undefined ? {} : { exitCode: exit.code }),
    ...(state.gap === undefined ? {} : { gap: state.gap }),
    method: "terminal.wait",
    reason,
    ...(exit?.signal === undefined ? {} : { signal: exit.signal }),
    terminalId: state.terminal.id,
  });
};

const consume = (state: WaitState, snapshot: LiveTerminalOutputSnapshot) => {
  state.gap ??= snapshot.gap;
  const hit = snapshot.chunks.find((chunk) => {
    state.cursor = chunk.cursor;
    state.window.push(chunk.bytes);
    return state.matcher?.(state.window.text()) === true;
  });
  if (hit !== undefined) return finishWait(state, "pattern");
  if (snapshot.head > state.cursor) state.cursor = snapshot.head;
  return;
};

const handleEvent = (
  context: LiveTerminalWaitContext,
  state: WaitState,
  event: LiveTerminalOutputEvent,
) =>
  Effect.gen(function* () {
    const latest =
      event.kind === "exit"
        ? (yield* context.database.showTerminal(state.terminal.id)).terminal
        : state.terminal;
    const snapshot = yield* context.output.snapshot(
      latest,
      state.cursor.toString(),
    );
    const hit = consume(state, snapshot);
    if (hit !== undefined) return Option.some(hit);
    if (event.kind === "exit")
      return Option.some(finishWait(state, "exit", latest));
    if (state.parameters.until === "quiet" && snapshot.chunks.length > 0)
      state.quietAtMs = (yield* Clock.currentTimeMillis) + state.quietMs;
    return Option.none();
  });

const stepOnce = (context: LiveTerminalWaitContext, state: WaitState) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const quiet = state.parameters.until === "quiet";
    const limit = quiet
      ? Math.min(state.deadlineMs, state.quietAtMs)
      : state.deadlineMs;
    if (now >= limit)
      return Option.some(
        finishWait(
          state,
          quiet && state.quietAtMs <= state.deadlineMs ? "quiet" : "timeout",
        ),
      );
    const next = yield* Effect.timeoutOption(
      PubSub.take(state.subscription),
      Duration.millis(limit - now),
    );
    return Option.isNone(next) || next.value.terminalId !== state.terminal.id
      ? Option.none()
      : yield* handleEvent(context, state, next.value);
  });

const matcherOf = (parameters: Protocol.TerminalWaitParameters) => {
  const pattern = parameters.pattern;
  if (parameters.until !== "pattern" || pattern === undefined) return;
  const regex =
    parameters.patternMode === "regex" ? new RegExp(pattern, "u") : undefined;
  return (text: string) =>
    regex === undefined ? text.includes(pattern) : regex.test(text);
};

const makeWaitState = (
  parameters: Protocol.TerminalWaitParameters,
  terminal: Protocol.Terminal,
  initial: LiveTerminalOutputSnapshot,
) =>
  Effect.map(
    Clock.currentTimeMillis,
    (start): Omit<WaitState, "subscription"> => {
      const quietMs = parameters.quietMs ?? 1000;
      const matcher = matcherOf(parameters);
      return {
        cursor: initial.head,
        deadlineMs:
          start +
          (parameters.timeoutMs ?? Protocol.MAX_TERMINAL_OBSERVER_WAIT_MS),
        gap: initial.gap,
        ...(matcher === undefined ? {} : { matcher }),
        parameters,
        quietAtMs: start + quietMs,
        quietMs,
        terminal,
        window: makeWindow(),
      };
    },
  );

const ENDED = new Set(["disconnected", "exited", "unavailable"]);

const runWait = (
  context: LiveTerminalWaitContext,
  parameters: Protocol.TerminalWaitParameters,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const subscription = yield* context.output.subscribe();
      const { terminal } = yield* context.database.showTerminal(
        parameters.terminalId,
      );
      const initial = yield* context.output.snapshot(
        terminal,
        parameters.afterCursor,
      );
      const state: WaitState = {
        ...(yield* makeWaitState(parameters, terminal, initial)),
        subscription,
      };
      const hit = consume(state, initial);
      if (hit !== undefined) return hit;
      if (ENDED.has(terminal.state)) return finishWait(state, "exit", terminal);
      return Option.getOrThrow(
        yield* Effect.repeat(stepOnce(context, state), {
          until: Option.isSome,
        }),
      );
    }),
  );

/** Bounded long-poll on a live terminal's output ring and lifecycle exit. */
export const waitLiveTerminal = Effect.fn("LiveTerminal.wait")(function* (
  context: LiveTerminalWaitContext,
  raw: unknown,
): Effect.fn.Return<Protocol.TerminalWaitResult, NodeRuntimeError> {
  const parameters = yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "frame_invalid",
        "The terminal wait parameters are invalid.",
      ),
    try: () => Protocol.terminalWaitParametersSchema.parse(raw),
  });
  const acquired = yield* context.waitAdmission.withPermitsIfAvailable(1)(
    runWait(context, parameters),
  );
  return Option.isSome(acquired)
    ? acquired.value
    : yield* Effect.fail(
        makeNodeRuntimeError(
          "saturated",
          "The Node reached the maximum active terminal waits.",
          true,
        ),
      );
});

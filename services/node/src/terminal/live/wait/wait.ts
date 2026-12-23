import { TextDecoder } from "node:util";

import * as Protocol from "@maiaos/protocol";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Option,
  type Semaphore,
} from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import * as StreamText from "../../../session/stream/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import type {
  LiveTerminalOutputService,
  LiveTerminalOutputSnapshot,
} from "../output/index.js";

export type LiveTerminalWaitContext = {
  readonly database: Pick<NodeDatabaseResource, "showTerminal">;
  readonly output: LiveTerminalOutputService;
  readonly waitAdmission: Semaphore.Semaphore;
};

type WindowState = {
  carry: string;
  decoder: TextDecoder;
  inOsc: boolean;
  oscEscape: boolean;
  text: string;
};

type WaitState = {
  cursor: bigint;
  readonly deadlineMs: number;
  gap: Protocol.TerminalWaitResult["gap"];
  readonly matcher?: (text: string) => boolean;
  readonly parameters: Protocol.TerminalWaitParameters;
  postDeadlinePasses: number;
  quietAtMs: number;
  readonly quietMs: number;
  readonly terminal: Protocol.Terminal;
  readonly window: ReturnType<typeof makeWindow>;
};

const ESC = "\u001B";
const BEL = "\u0007";
const ENDED = new Set(["disconnected", "exited", "unavailable"]);

const finishOsc = (state: WindowState, raw: string): string => {
  if (state.oscEscape && raw.startsWith("\\")) {
    state.inOsc = false;
    state.oscEscape = false;
    return raw.slice(1);
  }
  const bell = raw.indexOf(BEL);
  const st = raw.indexOf(`${ESC}\\`);
  if (bell === -1 && st === -1) {
    state.oscEscape = raw.endsWith(ESC);
    return "";
  }
  const cut = bell !== -1 && (st === -1 || bell < st) ? bell + 1 : st + 2;
  state.inOsc = false;
  state.oscEscape = false;
  return raw.slice(cut);
};

const pushCleanText = (state: WindowState, decoded: string): string => {
  const afterOsc = state.inOsc ? finishOsc(state, decoded) : decoded;
  const combined = `${state.carry}${afterOsc}`;
  const split = StreamText.splitOpenSequence(combined);
  state.carry = split.carry;
  if (split.carry.length === 0 && split.complete.length < combined.length) {
    const dropped = combined.slice(split.complete.length);
    if (dropped.startsWith(`${ESC}]`)) {
      state.inOsc = true;
      state.oscEscape = dropped.endsWith(ESC);
    }
  }
  if (split.complete.length > 0)
    state.text = `${state.text}${StreamText.sanitizeStreamText(split.complete)}`;
  return state.text;
};

const emptyWindowState = (): WindowState => ({
  carry: "",
  decoder: new TextDecoder("utf-8"),
  inOsc: false,
  oscEscape: false,
  text: "",
});

const makeWindow = () => {
  const cap = Protocol.MAX_TERMINAL_WAIT_EXCERPT_BYTES;
  let state = emptyWindowState();
  return {
    excerpt: (flush = false) => {
      const tail =
        flush && !state.inOsc
          ? StreamText.sanitizeStreamText(state.carry + state.decoder.decode())
          : "";
      return StreamText.utf8Suffix(`${state.text}${tail}`, cap);
    },
    push: (bytes: Uint8Array) =>
      pushCleanText(state, state.decoder.decode(bytes, { stream: true })),
    reset: () => {
      state = emptyWindowState();
    },
    trim: () => {
      state.text = StreamText.utf8Suffix(state.text, cap * 4);
    },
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

const REPLAY_YIELD_EVERY = 16;

const consumeChunk = (
  state: WaitState,
  chunk: LiveTerminalOutputSnapshot["chunks"][number],
): boolean => {
  state.cursor = chunk.cursor;
  const candidate = state.window.push(chunk.bytes);
  const matched = state.matcher?.(candidate) === true;
  state.window.trim();
  return matched;
};

const consume = (state: WaitState, snapshot: LiveTerminalOutputSnapshot) =>
  Effect.gen(function* () {
    if (snapshot.gap !== undefined) {
      state.gap ??= snapshot.gap;
      state.window.reset();
    }
    const batches = Array.from(
      { length: Math.ceil(snapshot.chunks.length / REPLAY_YIELD_EVERY) },
      (_, index) =>
        snapshot.chunks.slice(
          index * REPLAY_YIELD_EVERY,
          (index + 1) * REPLAY_YIELD_EVERY,
        ),
    );
    const matched = yield* batches.reduce<Effect.Effect<boolean>>(
      (previous, batch, batchIndex) =>
        Effect.flatMap(previous, (found) => {
          if (found) return Effect.succeed(true);
          const hit = batch.some((chunk) => consumeChunk(state, chunk));
          return hit || batchIndex + 1 === batches.length
            ? Effect.succeed(hit)
            : Effect.as(Effect.yieldNow, false);
        }),
      Effect.succeed(false),
    );
    if (matched) return finishWait(state, "pattern");
    if (snapshot.head > state.cursor) state.cursor = snapshot.head;
    return;
  });

const currentLimit = (state: WaitState): number =>
  state.parameters.until === "quiet"
    ? Math.min(state.deadlineMs, state.quietAtMs)
    : state.deadlineMs;

const finishDeadline = (state: WaitState) =>
  finishWait(
    state,
    state.parameters.until === "quiet" && state.quietAtMs <= state.deadlineMs
      ? "quiet"
      : "timeout",
  );

const reconcile = (context: LiveTerminalWaitContext, state: WaitState) =>
  Effect.gen(function* () {
    const { terminal } = yield* context.database.showTerminal(
      state.terminal.id,
    );
    const before = state.cursor;
    const snapshot = yield* context.output.snapshot(
      terminal,
      state.cursor.toString(),
    );
    const hit = yield* consume(state, snapshot);
    if (hit !== undefined) return Option.some(hit);
    if (ENDED.has(terminal.state))
      return Option.some(finishWait(state, "exit", terminal));
    if (state.parameters.until === "quiet" && snapshot.head > before) {
      const activityAtMs =
        snapshot.lastOutputAtMs ?? (yield* Clock.currentTimeMillis);
      state.quietAtMs = Math.max(state.quietAtMs, activityAtMs + state.quietMs);
    }
    return Option.none();
  });

const MAX_POST_DEADLINE_PASSES = 1;

const settleAtDeadline = (
  context: LiveTerminalWaitContext,
  state: WaitState,
  signal: Deferred.Deferred<true>,
) =>
  Effect.gen(function* () {
    const canRetry = (now: number) =>
      now < state.deadlineMs ||
      state.postDeadlinePasses < MAX_POST_DEADLINE_PASSES;
    const consumeRetry = (now: number) => {
      if (now >= state.deadlineMs) state.postDeadlinePasses += 1;
      return Option.none();
    };
    const now = yield* Clock.currentTimeMillis;
    if ((yield* Deferred.isDone(signal)) && canRetry(now))
      return consumeRetry(now);
    const finalSignal = yield* context.output.registerWaiter(state.terminal.id);
    const finalCheck = yield* reconcile(context, state);
    if (Option.isSome(finalCheck)) return finalCheck;
    const afterNow = yield* Clock.currentTimeMillis;
    if (afterNow < currentLimit(state)) return Option.none();
    if ((yield* Deferred.isDone(finalSignal)) && canRetry(afterNow))
      return consumeRetry(afterNow);
    return Option.some(finishDeadline(state));
  });

const stepOnce = (context: LiveTerminalWaitContext, state: WaitState) =>
  Effect.scoped(
    Effect.gen(function* () {
      const signal = yield* context.output.registerWaiter(state.terminal.id);
      const settled = yield* reconcile(context, state);
      if (Option.isSome(settled)) return settled;
      const now = yield* Clock.currentTimeMillis;
      const limit = currentLimit(state);
      if (now >= limit) return yield* settleAtDeadline(context, state, signal);
      yield* Effect.timeoutOption(
        Deferred.await(signal),
        Duration.millis(limit - now),
      );
      return Option.none();
    }),
  );

const matcherOf = (parameters: Protocol.TerminalWaitParameters) => {
  const pattern = parameters.pattern;
  if (parameters.until !== "pattern" || pattern === undefined) return;
  if (parameters.patternMode === "regex")
    return Protocol.compileTerminalWaitRegex(pattern);
  return (text: string) => text.includes(pattern);
};

const makeWaitState = (
  parameters: Protocol.TerminalWaitParameters,
  terminal: Protocol.Terminal,
  initial: LiveTerminalOutputSnapshot,
) =>
  Effect.map(Clock.currentTimeMillis, (start): WaitState => {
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
      postDeadlinePasses: 0,
      quietAtMs: start + quietMs,
      quietMs,
      terminal,
      window: makeWindow(),
    };
  });

const runWait = (
  context: LiveTerminalWaitContext,
  parameters: Protocol.TerminalWaitParameters,
) =>
  Effect.gen(function* () {
    const { terminal } = yield* context.database.showTerminal(
      parameters.terminalId,
    );
    const initial = yield* context.output.snapshot(
      terminal,
      parameters.afterCursor,
    );
    const state = yield* makeWaitState(parameters, terminal, initial);
    const hit = yield* consume(state, initial);
    if (hit !== undefined) return hit;
    if (ENDED.has(terminal.state)) return finishWait(state, "exit", terminal);
    return Option.getOrThrow(
      yield* Effect.repeat(stepOnce(context, state), {
        until: Option.isSome,
      }),
    );
  });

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

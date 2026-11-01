import { useEffect } from "react";

import { Cause, Effect, Exit } from "effect";

import type { LaunchOptions } from "../../../platform/runtime";
import type {
  LiveTerminalSession,
  TerminalChunk,
  TerminalClientError,
  TerminalClientService,
  TerminalEventsListResult,
  TerminalReadResult,
  TerminalShowResult,
} from "../client";
import {
  inspectTerminalRendererRetention,
  isTerminalRendererOutputBatchAllowed,
} from "../limits/index.ts";
import {
  advanceTerminalOutputCursor,
  decodeTerminalBase64,
  findTerminalEventGap,
  hasTerminalReadGap,
  terminalGapRecoveryGuidance,
  terminalLineFeedCount,
  type TerminalOutputBatch,
  terminalOutputGapGuidance,
  terminalPrunedHistoryGuidance,
} from "../output/index.ts";

import { projectTerminalOperatorError } from "./error-projection.ts";
import type { TerminalSessionViewEvent } from "./machine";
import {
  fenceTerminalSession,
  type TerminalSessionRecoveryReason,
} from "./recovery.ts";
import {
  isCurrentTerminalGeneration,
  resetTerminalSessionResources,
  type TerminalSessionResourceRef,
} from "./resources.ts";

const pollIntervalMs = 200;
const pollPageSize = 8;

/** Starts a terminal program on the client runtime; see `launchEffect`. */
export type RunTerminalEffect = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
  options: LaunchOptions<TValue, TError>,
) => void;

export type PollCursor = {
  readonly chunk: string;
  readonly event: string;
  readonly exited: boolean;
};
const pollStopped = Symbol("poll-stopped");
type PollResult = PollCursor | typeof pollStopped;
export type PollPage = {
  readonly events: TerminalEventsListResult;
  readonly read: TerminalReadResult;
};
export type PollContextBase = {
  readonly generation: number;
  readonly input: ConnectionInput;
  readonly service: TerminalClientService;
  readonly signal: AbortSignal;
};
export type PollContext = PollContextBase & { readonly cursor: PollCursor };

export type ConnectionInput = {
  readonly clearOutput: (deliveryId?: number) => void;
  readonly connectionKey: number;
  readonly enabled: boolean;
  readonly onRecoveryRequired: (reason: TerminalSessionRecoveryReason) => void;
  readonly release: () => void;
  readonly resources: TerminalSessionResourceRef;
  readonly run: RunTerminalEffect;
  readonly send: (event: TerminalSessionViewEvent) => void;
  readonly service: TerminalClientService;
  readonly setDetail: (detail: string) => void;
  readonly setOutput: (output: TerminalOutputBatch) => void;
  readonly terminalId: string;
};

const isLiveSession = (terminal: {
  readonly state: string;
}): terminal is LiveTerminalSession => terminal.state !== "unavailable";

const errorReason = (error: unknown): unknown =>
  error !== null && typeof error === "object"
    ? Reflect.get(error, "reason")
    : undefined;

const stopPolling = (
  input: ConnectionInput,
  detail: string,
  reason: TerminalSessionRecoveryReason,
): void => {
  input.resources.current.outputCursor = undefined;
  fenceTerminalSession(input, reason, detail);
};

const haltPollPage = (
  input: ConnectionInput,
  detail: string,
  reason: TerminalSessionRecoveryReason,
): Effect.Effect<PollResult> => {
  stopPolling(input, detail, reason);
  return Effect.succeed(pollStopped);
};

const readPollPage = (
  service: TerminalClientService,
  terminalId: string,
  cursor: PollCursor,
) =>
  Effect.all(
    {
      events: service.listEvents({
        afterTerminalCursor: cursor.event,
        limit: pollPageSize,
        terminalId,
      }),
      read: service.read({
        afterChunkCursor: cursor.chunk,
        limit: pollPageSize,
        terminalId,
      }),
    },
    { concurrency: 2 },
  );

const decodedChunks = (read: TerminalReadResult): readonly Uint8Array[] =>
  read.items.flatMap((chunk: TerminalChunk) =>
    "bytesBase64" in chunk ? [decodeTerminalBase64(chunk.bytesBase64)] : [],
  );

type OutputRetention = {
  readonly bytes: number;
  readonly lines: number;
  readonly state: "accept" | "output_saturated" | "retention_saturated";
};

const inspectOutputRetention = (
  input: ConnectionInput,
  chunks: readonly Uint8Array[],
): OutputRetention => {
  const bytes = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  if (!isTerminalRendererOutputBatchAllowed({ bytes, items: chunks.length })) {
    return { bytes, lines: 0, state: "output_saturated" };
  }
  const resources = input.resources.current;
  const retainedBytes = resources.renderedBytes + bytes;
  const lines = terminalLineFeedCount(chunks);
  const retainedLines = resources.renderedLines + lines;
  const decision = inspectTerminalRendererRetention({
    retainedInputBytes: retainedBytes,
    retainedLines,
  });
  return {
    bytes,
    lines,
    state: decision === "accept" ? "accept" : "retention_saturated",
  };
};

const commitOutputRetention = (
  input: ConnectionInput,
  retention: OutputRetention,
): void => {
  input.resources.current.renderedBytes += retention.bytes;
  input.resources.current.renderedLines += retention.lines;
};

const applyTerminalEvent = (
  input: ConnectionInput,
  event: TerminalEventsListResult["items"][number],
): boolean => {
  if ("type" in event && event.type === "controller-revoked") {
    input.resources.current.controller = undefined;
    input.send({ type: "releaseControl" });
    input.setDetail("Input control was revoked by the Maia node.");
  }
  if ("type" in event && event.type === "lifecycle-transition") {
    const resources = input.resources.current;
    resources.session = event.terminal;
    const lease = resources.controller;
    const keepsController =
      event.terminal.state === "running" &&
      lease?.terminalGeneration === event.terminal.generation;
    if (!keepsController) {
      resources.terminalRevision = event.terminal.revision;
      resources.controller = undefined;
      if (lease !== undefined) input.send({ type: "releaseControl" });
    }
  }
  return !("type" in event && event.type === "exit");
};

const applyTerminalEvents = (
  input: ConnectionInput,
  events: TerminalEventsListResult,
): boolean => {
  const exited = events.items.some(
    (event) => !applyTerminalEvent(input, event),
  );
  if (exited) {
    input.send({ type: "exit" });
    input.setDetail("Terminal exited. Draining durable scrollback…");
  }
  return exited;
};

const retentionDetail = (
  retention: Exclude<OutputRetention["state"], "accept">,
): string =>
  retention === "output_saturated"
    ? "The renderer output queue saturated before it accepted the complete batch. The durable cursor was not advanced; reload durable output in this pane."
    : "The bounded renderer retention limit was reached before the complete batch was accepted. The durable cursor was not advanced; reload durable output in this pane.";

type OutputDelivery = {
  readonly accepted: boolean;
  readonly deliveryId: number;
};

type PollPageCommit = {
  readonly delivery?: OutputDelivery;
  readonly retention: OutputRetention;
};

const nextDeliveryId = (input: ConnectionInput): number => {
  const resources = input.resources.current;
  resources.outputDeliverySequence =
    (resources.outputDeliverySequence + 1) % 1_000_000_000;
  return resources.outputDeliverySequence;
};

const deliverTerminalOutput = (
  input: ConnectionInput,
  bytes: readonly Uint8Array[],
  cursor: string,
) =>
  Effect.callback<OutputDelivery>((resume) => {
    const deliveryId = nextDeliveryId(input);
    let settled = false;
    const settle = (accepted: boolean) => {
      if (settled) return;
      settled = true;
      resume(Effect.succeed({ accepted, deliveryId }));
    };
    input.setOutput({
      accept: () => {
        settle(true);
      },
      bytes,
      cursor,
      deliveryId,
      reject: () => {
        settle(false);
      },
    });
    return Effect.sync(() => {
      settled = true;
      input.clearOutput(deliveryId);
    });
  });

const pollCursor = (
  page: PollPage,
  previous: PollCursor,
  exited: boolean,
): PollCursor => ({
  chunk: page.read.nextChunkCursor ?? page.read.headChunkCursor,
  event: page.events.nextTerminalCursor ?? page.events.headTerminalCursor,
  exited: previous.exited || exited,
});

const isTerminalDrainComplete = (page: PollPage, next: PollCursor): boolean =>
  next.exited &&
  page.read.nextChunkCursor === undefined &&
  page.events.nextTerminalCursor === undefined;

const commitOutputCursor = (
  input: ConnectionInput,
  advanced: PollCursor | undefined,
): PollCursor | undefined => {
  if (advanced !== undefined)
    input.resources.current.outputCursor = {
      chunk: advanced.chunk,
      terminalId: input.terminalId,
    };
  return advanced;
};

const stopForRejectedOutput = (input: ConnectionInput): void => {
  stopPolling(
    input,
    retentionDetail("output_saturated"),
    "output-resync-required",
  );
};

const finishPollPage = (
  context: PollContext,
  page: PollPage,
  commit: PollPageCommit,
): PollCursor | undefined => {
  const { cursor, generation, input, signal } = context;
  const { delivery, retention } = commit;
  if (!isCurrentTerminalGeneration(input.resources.current, generation, signal))
    return;
  if (delivery !== undefined) input.clearOutput(delivery.deliveryId);
  if (delivery?.accepted === false) {
    stopForRejectedOutput(input);
    return;
  }
  commitOutputRetention(input, retention);
  const next = pollCursor(
    page,
    cursor,
    applyTerminalEvents(input, page.events),
  );
  const advanced = commitOutputCursor(
    input,
    advanceTerminalOutputCursor(next, delivery?.accepted ?? true),
  );
  if (isTerminalDrainComplete(page, next)) {
    input.setDetail("Terminal exited. Durable scrollback is complete.");
    return;
  }
  return advanced;
};

type PollPageAdmission =
  | {
      readonly chunks: readonly Uint8Array[];
      readonly retention: OutputRetention;
    }
  | {
      readonly detail: string;
      readonly reason: TerminalSessionRecoveryReason;
    };

const droppedOutputNotice = new TextEncoder().encode(
  "\r\n[Earlier output was dropped: the Node keeps a bounded buffer.]\r\n",
);

/**
 * A durable event gap halts the pane. A pruned-history marker on a fresh
 * view's first page means the Node never kept the older events; the pane
 * shows a notice and moves past them. Later in the stream it means the pane
 * missed events it expected.
 */
const haltOnEventLoss = (
  events: PollPage["events"],
  freshView: boolean,
): PollPageAdmission | undefined => {
  if (findTerminalEventGap(events.items) !== undefined)
    return {
      detail: terminalGapRecoveryGuidance,
      reason: "event-resync-required",
    };
  return events.oldestRetainedCursor !== undefined && !freshView
    ? {
        detail: terminalPrunedHistoryGuidance,
        reason: "event-resync-required",
      }
    : undefined;
};

const admitPollPage = (
  input: ConnectionInput,
  page: PollPage,
  cursor: PollCursor,
): PollPageAdmission => {
  // A gap on a fresh view's first page means the Node never kept the older
  // output. A gap later in the stream means the pane lost output it expected.
  const freshView = cursor.chunk === "0";
  const eventHalt = haltOnEventLoss(page.events, freshView);
  if (eventHalt !== undefined) return eventHalt;
  if (hasTerminalReadGap(page.read) && !freshView)
    return {
      detail: terminalOutputGapGuidance,
      reason: "output-resync-required",
    };
  const chunks = [
    ...(hasTerminalReadGap(page.read) ||
    page.events.oldestRetainedCursor !== undefined
      ? [droppedOutputNotice]
      : []),
    ...decodedChunks(page.read),
  ];
  const retention = inspectOutputRetention(input, chunks);
  return retention.state === "accept"
    ? { chunks, retention }
    : {
        detail: retentionDetail(retention.state),
        reason: "output-resync-required",
      };
};

export const projectPollPage = (
  context: PollContext,
  page: PollPage,
): Effect.Effect<PollResult> => {
  const { cursor, generation, input, signal } = context;
  if (!isCurrentTerminalGeneration(input.resources.current, generation, signal))
    return Effect.succeed(pollStopped);
  const admission = admitPollPage(input, page, cursor);
  if ("reason" in admission)
    return haltPollPage(input, admission.detail, admission.reason);
  const { chunks, retention } = admission;
  if (chunks.length === 0)
    return Effect.succeed(
      finishPollPage(context, page, { retention }) ?? pollStopped,
    );
  return deliverTerminalOutput(
    input,
    chunks,
    page.read.nextChunkCursor ?? page.read.headChunkCursor,
  ).pipe(
    Effect.map(
      (delivery) =>
        finishPollPage(context, page, { delivery, retention }) ?? pollStopped,
    ),
  );
};

const waitForNextPoll = (next: PollResult): Effect.Effect<PollResult> =>
  next === pollStopped
    ? Effect.succeed<PollResult>(pollStopped)
    : Effect.sleep(pollIntervalMs).pipe(Effect.as<PollResult>(next));

const nextPollPage = (
  context: PollContextBase,
  cursor: PollCursor,
): Effect.Effect<PollResult, TerminalClientError> =>
  readPollPage(context.service, context.input.terminalId, cursor).pipe(
    Effect.flatMap((page) => projectPollPage({ ...context, cursor }, page)),
    Effect.flatMap(waitForNextPoll),
  );

/** Resumes after the last accepted chunk of this terminal, else starts fresh. */
export const initialPollCursor = (
  input: ConnectionInput,
  exited: boolean,
): PollCursor => {
  const committed = input.resources.current.outputCursor;
  return {
    chunk: committed?.terminalId === input.terminalId ? committed.chunk : "0",
    event: "0",
    exited,
  };
};

const pollTerminal = (context: PollContextBase, initiallyExited: boolean) => {
  let cursor = initialPollCursor(context.input, initiallyExited);
  let polling = true;
  return Effect.whileLoop({
    body: () => nextPollPage(context, cursor),
    step: (next) => {
      polling = next !== pollStopped;
      if (next !== pollStopped) cursor = next;
    },
    while: () => polling,
  });
};

const projectShownTerminal = (
  input: ConnectionInput,
  terminal: TerminalShowResult["terminal"],
): boolean | undefined => {
  if (!isLiveSession(terminal)) {
    input.setDetail("The Maia node reports that this terminal is unavailable.");
    input.send({ type: "controlDenied" });
    return;
  }
  const resources = input.resources.current;
  resources.session = terminal;
  resources.terminalRevision = terminal.revision;
  input.send(
    terminal.state === "exited" ? { type: "exit" } : { type: "connected" },
  );
  input.setDetail(`Durable terminal ${terminal.id} is connected.`);
  return terminal.state === "exited";
};

// Expo Metro's WebKit bundle miscompiles the traced Effect.fn
// provideParentSpan path. Keep this renderer boundary Effect-owned while
// using the installed untraced variant so terminal.show can execute.
const connectTerminal = Effect.fnUntraced(function* (
  service: TerminalClientService,
  context: Omit<PollContextBase, "service">,
) {
  const { generation, input, signal } = context;
  const shown = yield* service.show({ terminalId: input.terminalId });
  if (!isCurrentTerminalGeneration(input.resources.current, generation, signal))
    return;
  const initiallyExited = projectShownTerminal(input, shown.terminal);
  if (initiallyExited !== undefined)
    yield* pollTerminal({ ...context, service }, initiallyExited);
});

const handleConnectionFailure = (
  context: Omit<PollContextBase, "service">,
  error: unknown,
): void => {
  const { generation, input, signal } = context;
  if (!isCurrentTerminalGeneration(input.resources.current, generation, signal))
    return;
  const detail = projectTerminalOperatorError(error, "connection");
  if (errorReason(error) === "outcome_unknown") {
    stopPolling(input, detail, "mutation-outcome-unknown");
  } else {
    input.send({ type: "goOffline" });
    input.setDetail(detail);
  }
};

const runConnection = (
  input: ConnectionInput,
  generation: number,
  signal: AbortSignal,
): void => {
  input.run(connectTerminal(input.service, { generation, input, signal }), {
    onExit: (exit) => {
      if (Exit.isFailure(exit))
        handleConnectionFailure(
          { generation, input, signal },
          Cause.squash(exit.cause),
        );
    },
    signal,
  });
};

const startConnection = (input: ConnectionInput) => {
  input.release();
  const generation = resetTerminalSessionResources(input.resources.current);
  input.clearOutput();
  input.send({ type: "disconnect" });
  if (!input.enabled || input.terminalId.length === 0) return;
  const controller = new AbortController();
  input.resources.current.abort = controller;
  input.send({ type: "connect" });
  runConnection(input, generation, controller.signal);
  return () => {
    controller.abort();
    if (input.resources.current.abort === controller)
      input.resources.current.abort = undefined;
    input.release();
    input.send({ type: "disconnect" });
  };
};

export function useTerminalSessionConnection(input: ConnectionInput): void {
  useEffect(() => startConnection(input), [input]);
}

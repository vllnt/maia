import type * as Sdk from "@maiaos/sdk";

import {
  cell,
  type CliIo,
  formatRows,
  jsonLine,
  withPrunedHistory,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import type { CliNodeResult } from "../../local-node/index.js";

import type {
  CliTerminalEvent,
  CliTerminalEventsResult,
} from "./compact-events.js";
import type {
  CliOutputAudience,
  CliTerminalListItem,
  CliTerminalListResult,
  CliTerminalReadResult,
  CliTerminalShowResult,
  CliTerminalShowTerminal,
} from "./compact-list.js";

type TerminalJsonResult<TCommand extends string, TResult> = {
  readonly command: TCommand;
  readonly result: TResult;
};

export type CliTerminalResult =
  | CliTerminalEventsResult<CliOutputAudience>
  | CliTerminalListResult<CliOutputAudience>
  | CliTerminalReadResult
  | CliTerminalShowResult<CliOutputAudience>
  | TerminalJsonResult<"terminal.close", Sdk.LiveTerminalCloseResult>
  | TerminalJsonResult<
      "terminal.controller.acquire",
      Sdk.LiveTerminalControllerAcquireResult
    >
  | TerminalJsonResult<
      "terminal.controller.release",
      Sdk.LiveTerminalControllerReleaseResult
    >
  | TerminalJsonResult<
      "terminal.controller.request",
      Sdk.LiveTerminalControllerRequestResult
    >
  | TerminalJsonResult<
      "terminal.controller.request.show",
      Sdk.LiveTerminalControllerRequestShowResult
    >
  | TerminalJsonResult<"terminal.create", Sdk.TerminalCreateResult>
  | TerminalJsonResult<"terminal.input.write", Sdk.LiveTerminalWriteResult>
  | TerminalJsonResult<"terminal.resize", Sdk.LiveTerminalResizeResult>
  | TerminalJsonResult<"terminal.screen", Sdk.TerminalScreenResult>
  | TerminalJsonResult<"terminal.signal", Sdk.LiveTerminalSignalResult>
  | TerminalJsonResult<"terminal.wait", Sdk.TerminalWaitResult>;

const blockStatus = (
  b: NonNullable<NonNullable<Sdk.TerminalShowResult["live"]>["block"]>,
  short: boolean,
): string => {
  if (b.endedAt === undefined) return short ? "block=running" : "running";
  if (b.exitCode === undefined) return short ? "block=done" : "exit=unknown";
  return `${short ? "block=exit:" : "exit="}${String(b.exitCode)}`;
};

const formatTerminalProjection = (
  terminal:
    | CliTerminalListItem<CliOutputAudience>
    | CliTerminalShowTerminal<CliOutputAudience>,
  block?: NonNullable<Sdk.TerminalShowResult["live"]>["block"],
): string => {
  if (terminal.state === "unavailable")
    return `${cell(terminal.id)}\t${cell(terminal.state)}\t${cell(terminal.unavailability.code)}\t${cell(terminal.workspaceId)}`;
  if (!("capability" in terminal))
    throw new Error("Human live terminal TSV requires capability.tier.");
  return `${cell(terminal.id)}\t${cell(terminal.state)}\t${cell(terminal.capability.tier)}\t${cell(terminal.workspaceId)}${block === undefined ? "" : `\t${cell(blockStatus(block, true))}`}`;
};

export const formatTerminalList = (
  result: CliTerminalListResult<CliOutputAudience>,
): string => {
  const live = new Map(result.live?.map((s) => [s.terminalId, s.block]));
  return formatRows(
    result.items,
    (t) => formatTerminalProjection(t, live.get(t.id)),
    "No terminals.",
  );
};

/** The host's reason for a failed Terminal, as a row after it: step, then its words. */
const formatTerminalFailure = (
  terminal: CliTerminalShowTerminal<CliOutputAudience>,
): string => {
  const cleanup = "cleanup" in terminal ? terminal.cleanup : undefined;
  return cleanup?.state === "unknown" && cleanup.failure !== undefined
    ? `failure\t${cell(cleanup.failure.step)}\t${cell(cleanup.failure.message)}\n`
    : "";
};

export const formatTerminalShow = (
  result: CliTerminalShowResult<CliOutputAudience>,
): string =>
  `${formatTerminalProjection(result.terminal, result.live?.block)}\n${formatTerminalFailure(result.terminal)}`;

const formatTerminalEvent = (
  event: CliTerminalEvent<CliOutputAudience>,
): string => {
  if ("unavailability" in event) {
    if (!("globalCursor" in event))
      throw new Error("Human legacy terminal event TSV requires globalCursor.");
    return `${cell(event.cursor)}\t${cell(event.type)}\t${cell(event.globalCursor)}`;
  }
  return `${cell(event.cursor)}\t${cell(event.type)}`;
};

export const formatTerminalEvents = (
  result: CliTerminalEventsResult<CliOutputAudience>,
): string =>
  withPrunedHistory(
    formatRows(result.items, formatTerminalEvent),
    result.oldestRetainedCursor !== undefined,
  ) +
  (result.live?.truncated === true ? "Live blocks truncated.\n" : "") +
  formatRows(
    result.live?.events ?? [],
    (b) =>
      `block\t${cell(b.id)}\t${cell(`${b.startCursor}..${b.endCursor ?? ""}`)}\t${cell(blockStatus(b, false))}${b.cwd === undefined ? "" : `\t${cell(b.cwd)}`}`,
  );

/** A lost cursor leads with a gap row naming the oldest output still held. */
export const formatTerminalRead = (result: CliTerminalReadResult): string =>
  (result.gap === undefined
    ? ""
    : `gap\t${result.gap.reason}\t${cell(result.gap.oldestAvailableCursor)}\n`) +
  formatRows(
    result.items,
    (chunk) => `${cell(chunk.cursor)}\t${chunk.bytesBase64}`,
  );

const formatTerminalWait = (result: Sdk.TerminalWaitResult): string => {
  const signal = result.signal === undefined ? "" : `\tsignal=${result.signal}`;
  const exit =
    result.exitCode === undefined
      ? signal
      : `\texit=${String(result.exitCode)}`;
  const gap =
    result.gap === undefined
      ? ""
      : `gap\t${result.gap.reason}\t${cell(result.gap.oldestAvailableCursor)}\n`;
  const body =
    result.excerpt.length === 0
      ? ""
      : `${result.excerpt}${result.excerpt.endsWith("\n") ? "" : "\n"}`;
  return `${gap}${result.reason}\t${cell(result.cursor)}${exit}\n${body}`;
};

/** Each terminal result as a person reads it. */
export const formatTerminalResult = (result: CliTerminalResult): string => {
  if (result.command === "terminal.events") return formatTerminalEvents(result);
  if (result.command === "terminal.list") return formatTerminalList(result);
  if (result.command === "terminal.read") return formatTerminalRead(result);
  if (result.command === "terminal.screen")
    return `${result.result.rows.join("\n")}\n`;
  if (result.command === "terminal.show") return formatTerminalShow(result);
  if (result.command === "terminal.wait")
    return formatTerminalWait(result.result);
  return jsonLine(result.result);
};

/** Writes one terminal leaf's result. */
export const writeTerminalResult = <TValue>(
  result: CliNodeResult<TValue>,
  context: { readonly io: CliIo; readonly json: boolean },
  map: (value: TValue) => CliTerminalResult,
): number =>
  writeNodeResult(result, context, {
    toResult: map,
    toText: formatTerminalResult,
  });

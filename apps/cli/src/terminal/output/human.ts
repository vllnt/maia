import type {
  LiveTerminalCloseResult,
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowResult,
  LiveTerminalResizeResult,
  LiveTerminalSignalResult,
  LiveTerminalWriteResult,
  TerminalCreateResult,
  TerminalListResult,
} from "@maiaos/sdk";

import {
  cell,
  type CliIo,
  formatRows,
  jsonLine,
  writeNodeResult,
} from "../../command-line/index.js";
import type { CliNodeResult } from "../../local-node/index.js";

import type {
  CliLiveTerminal,
  CliOutputAudience,
  CliTerminalEvent,
  CliTerminalEventsResult,
  CliTerminalListItem,
  CliTerminalListResult,
  CliTerminalReadResult,
  CliTerminalShowResult,
  CliTerminalShowTerminal,
} from "./compact-list.js";

type UnavailableTerminal = Extract<
  TerminalListResult["items"][number],
  { readonly state: "unavailable" }
>;

type UnavailableTerminalCreateResult = Extract<
  TerminalCreateResult,
  { readonly accepted: false }
>;

type InteractiveTerminalCreateResult = Exclude<
  TerminalCreateResult,
  UnavailableTerminalCreateResult
>;

export type CliTerminalResult =
  | CliTerminalEventsResult<CliOutputAudience>
  | CliTerminalListResult<CliOutputAudience>
  | CliTerminalReadResult
  | CliTerminalShowResult<CliOutputAudience>
  | {
      readonly command: "terminal.close";
      readonly result: LiveTerminalCloseResult;
    }
  | {
      readonly command: "terminal.controller.acquire";
      readonly result: LiveTerminalControllerAcquireResult;
    }
  | {
      readonly command: "terminal.controller.release";
      readonly result: LiveTerminalControllerReleaseResult;
    }
  | {
      readonly command: "terminal.controller.request";
      readonly result: LiveTerminalControllerRequestResult;
    }
  | {
      readonly command: "terminal.controller.request.show";
      readonly result: LiveTerminalControllerRequestShowResult;
    }
  | {
      readonly command: "terminal.create";
      readonly result:
        | InteractiveTerminalCreateResult
        | {
            readonly accepted: false;
            readonly delivery: UnavailableTerminalCreateResult["delivery"];
            readonly receipt: UnavailableTerminalCreateResult["receipt"];
            readonly state: UnavailableTerminal["state"];
            readonly terminalId: string;
            readonly unavailability: UnavailableTerminal["unavailability"];
            readonly workspaceId: string;
            readonly workspaceRevision: string;
          };
    }
  | {
      readonly command: "terminal.input.write";
      readonly result: LiveTerminalWriteResult;
    }
  | {
      readonly command: "terminal.resize";
      readonly result: LiveTerminalResizeResult;
    }
  | {
      readonly command: "terminal.signal";
      readonly result: LiveTerminalSignalResult;
    };

const isHumanLiveTerminal = (
  terminal:
    | CliTerminalListItem<CliOutputAudience>
    | CliTerminalShowTerminal<CliOutputAudience>,
): terminal is CliLiveTerminal<"human"> =>
  terminal.state !== "unavailable" && "capability" in terminal;

const formatTerminalProjection = (
  terminal:
    | CliTerminalListItem<CliOutputAudience>
    | CliTerminalShowTerminal<CliOutputAudience>,
): string => {
  if (terminal.state === "unavailable") {
    return `${cell(terminal.id)}\t${cell(terminal.state)}\t${cell(terminal.unavailability.code)}\t${cell(terminal.workspaceId)}`;
  }
  if (!isHumanLiveTerminal(terminal)) {
    throw new Error("Human live terminal TSV requires capability.tier.");
  }
  return `${cell(terminal.id)}\t${cell(terminal.state)}\t${cell(terminal.capability.tier)}\t${cell(terminal.workspaceId)}`;
};

export const formatTerminalList = (
  result: CliTerminalListResult<CliOutputAudience>,
): string =>
  formatRows(result.items, formatTerminalProjection, "No terminals.");

export const formatTerminalShow = (
  result: CliTerminalShowResult<CliOutputAudience>,
): string => `${formatTerminalProjection(result.terminal)}\n`;

const isHumanLegacyEvent = (
  event: CliTerminalEvent<CliOutputAudience>,
): event is Extract<
  CliTerminalEvent<"human">,
  { readonly unavailability: unknown }
> => "unavailability" in event && "globalCursor" in event;

const formatTerminalEvent = (
  event: CliTerminalEvent<CliOutputAudience>,
): string => {
  if ("unavailability" in event) {
    if (!isHumanLegacyEvent(event)) {
      throw new Error("Human legacy terminal event TSV requires globalCursor.");
    }
    return `${cell(event.cursor)}\t${cell(event.type)}\t${cell(event.globalCursor)}`;
  }
  return `${cell(event.cursor)}\t${cell(event.type)}`;
};

export const formatTerminalEvents = (
  result: CliTerminalEventsResult<CliOutputAudience>,
): string => formatRows(result.items, formatTerminalEvent);

/** A lost cursor leads with a gap row naming the oldest output still held. */
export const formatTerminalRead = (result: CliTerminalReadResult): string =>
  (result.gap === undefined
    ? ""
    : `gap\t${result.gap.reason}\t${cell(result.gap.oldestAvailableCursor)}\n`) +
  formatRows(
    result.items,
    (chunk) => `${cell(chunk.cursor)}\t${chunk.bytesBase64}`,
  );

/** Each terminal result as a person reads it. */
export const formatTerminalResult = (result: CliTerminalResult): string => {
  switch (result.command) {
    case "terminal.create":
      return "accepted" in result.result && !result.result.accepted
        ? `${result.result.terminalId}\t${result.result.state}\t${result.result.unavailability.code}\n`
        : jsonLine(result.result);
    case "terminal.close":
    case "terminal.controller.acquire":
    case "terminal.controller.release":
    case "terminal.controller.request":
    case "terminal.controller.request.show":
    case "terminal.input.write":
    case "terminal.resize":
    case "terminal.signal":
      return jsonLine(result.result);
    case "terminal.events":
      return formatTerminalEvents(result);
    case "terminal.list":
      return formatTerminalList(result);
    case "terminal.read":
      return formatTerminalRead(result);
    case "terminal.show":
      return formatTerminalShow(result);
  }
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

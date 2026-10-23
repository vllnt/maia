import type {
  FailureDetail,
  TurnInterruptResult,
  TurnQueueListResult,
  TurnShowResult,
  TurnTokenUsage,
  TurnWaitResult,
} from "@maiaos/sdk";

import { block, cell } from "../../command-line/index.js";
import { formatFailure } from "../output/index.js";

export type CliTurnMutation = {
  readonly command: "turn.cancel" | "turn.interrupt" | "turn.send";
  readonly result: {
    readonly delivery: TurnInterruptResult["delivery"];
    readonly receipt: TurnInterruptResult["receipt"];
    readonly revision: string;
    readonly sessionId: string;
    readonly state: TurnInterruptResult["turn"]["state"];
    readonly turnId: string;
  };
};

export type CliTurnShow = {
  readonly command: "turn.show";
  readonly result:
    | (TurnShowResult & { readonly contentIncluded: true })
    | {
        readonly contentIncluded: false;
        readonly method: "turn.show";
        readonly turn: {
          readonly failure?: FailureDetail;
          readonly failureReason?: string;
          readonly id: string;
          readonly inputBytes: number;
          readonly responseBytes?: number;
          readonly revision: string;
          readonly sessionId: string;
          readonly sessionRevision: string;
          readonly state: TurnShowResult["turn"]["state"];
          readonly tokenUsage?: TurnTokenUsage;
        };
      };
};

export type CliTurnWait = {
  readonly command: "turn.wait";
  readonly result: TurnWaitResult;
};

export type CliTurnQueue = {
  readonly command: "turn.queue.list";
  readonly result: TurnQueueListResult;
};

const tab = (values: readonly unknown[]): string => values.join("\t");

export const formatTurnMutation = ({ result }: CliTurnMutation): string =>
  `${result.turnId}\t${result.state}\t${result.revision}\n`;

/** The running turn first, then each queued turn in dispatch order with its position. */
export const formatTurnQueue = ({ result }: CliTurnQueue): string => {
  const { activeTurn, queue } = result;
  const active =
    activeTurn === undefined
      ? ""
      : `${tab([activeTurn.state, activeTurn.id, activeTurn.revision])}\n`;
  return `${active}${queue
    .map(
      (entry) =>
        `${tab(["queued", entry.position, entry.id, entry.revision, cell(entry.inputPreview.replaceAll(/\s+/gu, " "))])}\n`,
    )
    .join("")}`;
};

/** Token counts a turn reported, and its model calls when the runtime counted them. */
const formatUsage = (usage: TurnTokenUsage | undefined): string =>
  usage === undefined
    ? ""
    : `tokens: input ${String(usage.inputTokens)} (cached ${String(usage.cachedInputTokens)}), output ${String(usage.outputTokens)} (reasoning ${String(usage.reasoningOutputTokens)}), total ${String(usage.totalTokens)}${usage.modelCallCount === undefined ? "" : `, model calls ${String(usage.modelCallCount)}`}\n`;

const formatContent = (turn: TurnShowResult["turn"]): string =>
  `input:\n${block(turn.input.text)}\n${turn.state === "completed" ? `response:\n${block(turn.responseText)}\n` : ""}`;

const shownContent = (result: CliTurnShow["result"]): string =>
  result.contentIncluded ? formatContent(result.turn) : "";

export const formatTurnShow = ({ result }: CliTurnShow): string => {
  const { turn } = result;
  const failure =
    "failure" in turn &&
    (turn.state === "failed" || turn.state === "outcome-unknown")
      ? formatFailure(turn.failure, turn.state)
      : "";
  const usage = "tokenUsage" in turn ? formatUsage(turn.tokenUsage) : "";
  return `${tab([turn.id, turn.state, turn.revision, turn.sessionId])}\n${failure}${usage}${shownContent(result)}`;
};

export const formatTurnWait = ({ result }: CliTurnWait): string =>
  result.turns
    .map(
      (turn) =>
        `${tab([turn.id, turn.state, turn.revision, turn.sessionId, ...(turn.failureReason === undefined ? [] : [turn.failureReason])])}\n${turn.state === "failed" || turn.state === "outcome-unknown" ? formatFailure(turn.failure, turn.state) : ""}`,
    )
    .join("");

const EXIT_FAILED = 70;
const EXIT_DEADLINE = 74;
const EXIT_OUTCOME_UNKNOWN = 76;

/**
 * A wait that ended before its turns settled exits 74; a settled turn whose
 * outcome is unknown 76, and one that failed 70, so a script never reads a
 * failed turn as done.
 */
export const turnWaitExitCode = (result: TurnWaitResult): number => {
  if (!result.satisfied) return EXIT_DEADLINE;
  if (result.turns.some((turn) => turn.state === "outcome-unknown"))
    return EXIT_OUTCOME_UNKNOWN;
  return result.turns.some((turn) => turn.state === "failed") ? EXIT_FAILED : 0;
};

import type {
  FailureDetail,
  TurnAttachmentPolicyResult,
  TurnAttachmentReadResult,
  TurnCancelResult,
  TurnInterruptResult,
  TurnQueueEditResult,
  TurnQueueListResult,
  TurnQueuePromoteResult,
  TurnSendResult,
  TurnShowResult,
  TurnSteerConfirmResult,
  TurnSteerPreviewResult,
  TurnTokenUsage,
  TurnWaitResult,
} from "@maiaos/sdk";

import {
  block,
  cell,
  fields,
  formatRows,
  tab,
} from "../../../command-line/emit/index.js";
import { formatFailure } from "../../output/index.js";

type SteerPreview = TurnSteerPreviewResult;
type SteerConfirmed = TurnSteerConfirmResult;

export type CliTurnMutation = {
  readonly command:
    | "turn.cancel"
    | "turn.interrupt"
    | "turn.queue.edit"
    | "turn.queue.promote"
    | "turn.send";
  readonly result: {
    readonly delivery: TurnInterruptResult["delivery"];
    /** Present on a cancel or a promote: `already_dispatched` means the turn left the queue first and keeps going. */
    readonly outcome?:
      TurnCancelResult["outcome"] | TurnQueuePromoteResult["outcome"];
    /** Present when a send-now or a promote reached a running turn: `native` (never on a promote) added the text to it, `interrupt-restart` ended it. */
    readonly path?: TurnSendResult["path"];
    readonly receipt: TurnInterruptResult["receipt"];
    readonly revision: string;
    readonly sessionId: string;
    /** The running turn that `path` reached. */
    readonly sourceTurnId?: string;
    readonly state: TurnInterruptResult["turn"]["state"];
    readonly turnId: string;
    /** Present when `turn send --wait` waited for the turn. */
    readonly wait?: TurnWaitResult;
  };
};

export const summarizeTurnMutation = (
  result:
    | SteerConfirmed
    | TurnCancelResult
    | TurnInterruptResult
    | TurnQueueEditResult
    | TurnQueuePromoteResult
    | TurnSendResult,
): CliTurnMutation["result"] => ({
  delivery: result.delivery,
  receipt: result.receipt,
  revision: result.turn.revision,
  sessionId: result.turn.sessionId,
  state: result.turn.state,
  turnId: result.turn.id,
  ...("sourceTurnId" in result &&
  result.path !== undefined &&
  result.sourceTurnId !== undefined
    ? { path: result.path, sourceTurnId: result.sourceTurnId }
    : {}),
});

/** A steer preview shows the path the executor takes and what that path discards; its proof stays in `--json`. */
export type CliTurnSteerPreview = {
  readonly command: "turn.steer.preview";
  readonly result: SteerPreview;
};

/** A confirmed steer reports how it ran (`path`) and what became of the turn it targeted. */
export type CliTurnSteer = {
  readonly command: "turn.steer.confirm";
  readonly result: CliTurnMutation["result"] & {
    readonly path: SteerConfirmed["path"];
    readonly sourceState: SteerConfirmed["source"]["state"];
    readonly sourceTurnId: string;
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
          readonly harness?: string;
          readonly id: string;
          readonly inputBytes: number;
          readonly model?: string;
          readonly reportedCostUsd?: number;
          readonly responseBytes?: number;
          readonly revision: string;
          readonly sessionId: string;
          readonly sessionRevision: string;
          readonly state: TurnShowResult["turn"]["state"];
          readonly tokenUsage?: TurnTokenUsage;
        };
      }
    /** `--latest` on a Session with no turn that has output: no `turn`. */
    | {
        readonly contentIncluded: false;
        readonly method: "turn.show";
        readonly turn?: undefined;
      };
};

export type CliTurnWait = {
  readonly command: "turn.wait";
  readonly result: TurnWaitResult;
};

export type CliTurnAttachments = {
  readonly command: "turn.attachment.policy";
  readonly result: TurnAttachmentPolicyResult;
};

export type CliTurnAttachmentRead = {
  readonly command: "turn.attachment.read";
  readonly result: TurnAttachmentReadResult;
};

export type CliTurnQueue = {
  readonly command: "turn.queue.list";
  readonly result: TurnQueueListResult;
};

export const formatTurnAttachments = ({ result }: CliTurnAttachments): string =>
  fields([
    ["session", result.sessionId],
    ["accepted", String(result.accepted)],
    ["max-bytes", String(result.maxBytes)],
    ["types", result.mediaTypes.join(",")],
  ]);

/** The file's record; `--json` carries its bytes as base64 in `data`. */
export const formatTurnAttachmentRead = ({
  result,
}: CliTurnAttachmentRead): string =>
  fields([
    ["session", result.sessionId],
    ["name", result.attachment.name],
    ["type", result.attachment.mediaType],
    ["bytes", String(result.attachment.byteLength)],
    ["sha256", result.attachment.sha256],
  ]);

export const formatTurnMutation = ({ result }: CliTurnMutation): string =>
  fields([
    ["turn", result.turnId],
    ["outcome", result.outcome],
    ["state", result.state],
    ["revision", result.revision],
    ["path", result.path],
    ["source", result.sourceTurnId],
  ]);

export const formatTurnSteer = ({ result }: CliTurnSteer): string =>
  fields([
    ["turn", result.turnId],
    ["state", result.state],
    ["revision", result.revision],
    ["path", result.path],
    ["source", `${result.sourceTurnId} ${result.sourceState}`],
  ]);

/** What the path costs: the fallback ends the running turn and drops the work it has not finished. */
const steerEffect = (path: SteerPreview["path"]): string =>
  path === "interrupt-restart"
    ? "interrupts the running turn and discards its in-flight work, then runs the new input as the next turn"
    : "adds the new input to the running turn";

export const formatTurnSteerPreview = ({
  result,
}: CliTurnSteerPreview): string =>
  fields([
    ["turn", result.turnId],
    ["path", result.path],
    ["effect", steerEffect(result.path)],
    ["command", result.commandId],
    ["revision", result.expectedRevision],
    ["valid until", result.validUntil],
  ]);

/** A send that waited prints the turn's final state; one that did not, the queued turn. */
export const formatTurnSend = (output: CliTurnMutation): string =>
  output.result.wait === undefined
    ? formatTurnMutation(output)
    : formatTurnWait({ command: "turn.wait", result: output.result.wait });

const turnFields = (
  turn: Pick<
    TurnWaitResult["turns"][number],
    "id" | "revision" | "sessionId" | "state"
  >,
  reason?: string,
): string =>
  fields([
    ["turn", turn.id],
    ["state", turn.state],
    ["revision", turn.revision],
    ["session", turn.sessionId],
    ["reason", reason],
  ]);

/** The running turn first, then each queued turn in dispatch order with its position. */
export const formatTurnQueue = ({ result }: CliTurnQueue): string => {
  const { activeTurn, queue } = result;
  const rows = [
    ...(activeTurn === undefined
      ? []
      : [["-", activeTurn.state, activeTurn.id, activeTurn.revision, ""]]),
    ...queue.map((entry) => [
      String(entry.position),
      "queued",
      entry.id,
      entry.revision,
      cell(entry.inputPreview.replaceAll(/\s+/gu, " ")),
    ]),
  ];
  return formatRows(rows, tab, {
    empty: "no running or queued turn",
    headers: ["POSITION", "STATE", "TURN", "REVISION", "INPUT"],
  });
};

const formatContext = (usage: TurnTokenUsage): string =>
  usage.contextTokens === undefined || usage.contextWindow === undefined
    ? ""
    : `context: ${String(usage.contextTokens)} of ${String(usage.contextWindow)} tokens (${String(Math.round((100 * usage.contextTokens) / usage.contextWindow))}%)\n`;

const formatCached = (usage: TurnTokenUsage): string =>
  `cached ${String(usage.cachedInputTokens)}${usage.cacheWriteTokens === undefined ? "" : `, cache writes ${String(usage.cacheWriteTokens)}`}`;

/** Token counts a turn reported, its model calls when counted, and its context in use. */
const formatUsage = (usage: TurnTokenUsage | undefined): string =>
  usage === undefined
    ? ""
    : `tokens: input ${String(usage.inputTokens)} (${formatCached(usage)}), output ${String(usage.outputTokens)} (reasoning ${String(usage.reasoningOutputTokens)}), total ${String(usage.totalTokens)}${usage.modelCallCount === undefined ? "" : `, model calls ${String(usage.modelCallCount)}`}\n${formatContext(usage)}`;

/** What ran a completed turn and what its vendor said it cost; nothing it did not record. */
const formatRun = (turn: {
  readonly harness?: string;
  readonly model?: string;
  readonly reportedCostUsd?: number;
}): string => {
  const parts = [
    ...(turn.harness === undefined ? [] : [`harness ${turn.harness}`]),
    ...(turn.model === undefined ? [] : [`model ${turn.model}`]),
    ...(turn.reportedCostUsd === undefined
      ? []
      : [`reported cost $${String(turn.reportedCostUsd)}`]),
  ];
  return parts.length === 0 ? "" : `run: ${parts.join(", ")}\n`;
};

const formatContent = (turn: TurnShowResult["turn"]): string =>
  `input:\n${block(turn.input.text)}\n${turn.state === "completed" ? `response:\n${block(turn.responseText)}\n` : ""}`;

const shownContent = (result: CliTurnShow["result"]): string =>
  result.contentIncluded && result.turn !== undefined
    ? formatContent(result.turn)
    : "";

export const formatTurnShow = ({ result }: CliTurnShow): string => {
  const { turn } = result;
  if (turn === undefined) return "no turn with output yet\n";
  const failure =
    "failure" in turn &&
    (turn.state === "failed" || turn.state === "outcome-unknown")
      ? formatFailure(turn.failure, turn.state)
      : "";
  const usage = "tokenUsage" in turn ? formatUsage(turn.tokenUsage) : "";
  const run = turn.state === "completed" ? formatRun(turn) : "";
  return `${turnFields(turn)}${failure}${run}${usage}${shownContent(result)}`;
};

/** Each turn as labeled lines, a blank line between turns. */
export const formatTurnWait = ({ result }: CliTurnWait): string =>
  result.turns
    .map(
      (turn) =>
        `${turnFields(turn, turn.failureReason)}${turn.state === "failed" || turn.state === "outcome-unknown" ? formatFailure(turn.failure, turn.state) : ""}`,
    )
    .join("\n");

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

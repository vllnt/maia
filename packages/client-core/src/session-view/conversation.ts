import type { Session } from "@maiaos/sdk";

import type {
  SessionViewItem,
  SessionViewTurn,
} from "../session-attach/index.js";

import type { LiveState } from "./live.js";
import type { TimelineTurn } from "./timeline.js";

/**
 * One turn as the conversation renders it. `items` come from the live item
 * stream; a turn the stream never carried (older than streaming, or still
 * queued) shows its prompt and final reply from the timeline instead.
 */
export type ConversationTurn = {
  readonly failureReason?: string;
  /** The prompt as sent, when no streamed user message carries it. */
  readonly input?: string;
  readonly items: readonly SessionViewItem[];
  readonly responseText?: string;
  readonly status: SessionViewTurn["status"] | TimelineTurn["state"];
  readonly turnId: string;
};

const PENDING = new Set<TimelineTurn["state"]>(["dispatching", "queued"]);

const fromTimeline = (turn: TimelineTurn): ConversationTurn => ({
  ...(turn.failureReason === undefined
    ? {}
    : { failureReason: turn.failureReason }),
  input: turn.inputText,
  items: [],
  ...(turn.responseText === undefined
    ? {}
    : { responseText: turn.responseText }),
  status: turn.state,
  turnId: turn.turnId,
});

const hasUserMessage = (turn: SessionViewTurn) =>
  turn.items.some(
    ({ item }) => item.kind === "message" && item.role === "user",
  );

const fromLive = (
  turn: SessionViewTurn,
  timeline?: TimelineTurn,
): ConversationTurn => ({
  ...(timeline?.failureReason === undefined
    ? {}
    : { failureReason: timeline.failureReason }),
  ...(timeline === undefined || hasUserMessage(turn)
    ? {}
    : { input: timeline.inputText }),
  items: turn.items.filter(({ item }) => item.kind !== "usage"),
  status: turn.status,
  turnId: turn.turnId,
});

/**
 * The conversation in Node order: unstreamed turns that finished before
 * streaming, then the streamed turns, then turns still
 * waiting to start. The stream wins for every turn it carries.
 */
export const projectConversation = (
  timeline: readonly TimelineTurn[],
  live?: LiveState,
): readonly ConversationTurn[] => {
  const streamed = live?.view.turns ?? [];
  const streamedIds = new Set(streamed.map((turn) => turn.turnId));
  const byId = new Map(timeline.map((turn) => [turn.turnId, turn]));
  const unstreamed = timeline.filter((turn) => !streamedIds.has(turn.turnId));
  return [
    ...unstreamed.filter((turn) => !PENDING.has(turn.state)).map(fromTimeline),
    ...streamed.map((turn) => fromLive(turn, byId.get(turn.turnId))),
    ...unstreamed.filter((turn) => PENDING.has(turn.state)).map(fromTimeline),
  ];
};

/** Turns accepted but not started yet, oldest first, for the composer. */
export const queuedTurns = (
  timeline: readonly TimelineTurn[],
): readonly TimelineTurn[] =>
  timeline.filter((turn) => PENDING.has(turn.state));

/** The tokens the turns in view used, from their streamed usage items. */
const tokensInView = (live?: LiveState): number | undefined => {
  const usage = (live?.view.turns ?? []).flatMap((turn) =>
    turn.items.flatMap(({ item }) =>
      item.kind === "usage" ? [item.totalTokens] : [],
    ),
  );
  return usage.length === 0
    ? undefined
    : usage.reduce((total, tokens) => total + tokens, 0);
};

const ACTIVE = new Set<Session["state"]>([
  "running",
  "starting",
  "waiting-approval",
  "recovering",
]);

/** A whole-second duration as `1h 2m`, `3m 4s` or `5s`. */
export const durationLabel = (milliseconds: number): string => {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${String(hours)}h ${String(minutes)}m`;
  if (minutes > 0) return `${String(minutes)}m ${String(seconds % 60)}s`;
  return `${String(seconds)}s`;
};

/** A token count as `950` or `4.2k`. */
export const tokenLabel = (tokens: number): string =>
  tokens < 1000 ? String(tokens) : `${(tokens / 1000).toFixed(1)}k`;

export type SessionSummary = {
  readonly connection?: string;
  /** Running time for an active Session, total time for a settled one. */
  readonly elapsed?: string;
  readonly executor?: string;
  readonly model?: string;
  readonly title: string;
  readonly tokens?: string;
  readonly turns: number;
};

const EXECUTOR_LABELS = new Map([
  ["claude-code", "Claude Code"],
  ["codex-cli", "Codex CLI"],
]);

/** The first line of the first prompt, as a title; at most 80 characters. */
const titleOf = (conversation: readonly ConversationTurn[]) => {
  const first = conversation
    .flatMap((turn) => [
      turn.input,
      ...turn.items.flatMap(({ item, text }) =>
        item.kind === "message" && item.role === "user" ? [text] : [],
      ),
    ])
    .find((text) => text !== undefined && text.trim() !== "");
  const line = first?.trim().split("\n")[0]?.trim();
  if (line === undefined) return;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
};

const elapsedOf = (session: Session, now: number) => {
  const start = Date.parse(session.createdAt);
  const end = ACTIVE.has(session.state) ? now : Date.parse(session.updatedAt);
  return Number.isNaN(start) || Number.isNaN(end)
    ? undefined
    : durationLabel(end - start);
};

/**
 * The summary lines of the Session detail. `now` is the view's last
 * observation time, so the elapsed line moves with Node activity.
 */
export const projectSessionSummary = (input: {
  readonly connectionName?: string;
  readonly conversation: readonly ConversationTurn[];
  readonly live?: LiveState;
  readonly now?: number;
  readonly session?: Session;
}): SessionSummary => {
  const { connectionName, conversation, live, now, session } = input;
  const executor = session?.executor;
  const elapsed =
    session === undefined || now === undefined
      ? undefined
      : elapsedOf(session, now);
  const tokens = tokensInView(live);
  return {
    ...(executor === undefined
      ? {}
      : {
          connection: connectionName ?? executor.connectionId,
          executor: EXECUTOR_LABELS.get(executor.kind) ?? executor.kind,
        }),
    ...(elapsed === undefined ? {} : { elapsed }),
    ...(executor?.model === undefined ? {} : { model: executor.model }),
    title: titleOf(conversation) ?? "Untitled Session",
    ...(tokens === undefined ? {} : { tokens: tokenLabel(tokens) }),
    turns: conversation.length,
  };
};

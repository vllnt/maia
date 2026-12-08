import type { SessionHistorySearchResult } from "@maiaos/sdk";

import type { ConversationMessage } from "../..";

export type HistoryMatch = SessionHistorySearchResult["matches"][number];

export const MATCH_PAGE = 50;

export const pageOf = (position: number) =>
  Math.floor(position / MATCH_PAGE) * MATCH_PAGE;

export const nextMatch = (
  position: number,
  direction: -1 | 1,
  total: number,
) => (total === 0 ? 0 : (position + direction + total) % total);

export const hitOf = (page: SessionHistorySearchResult, position: number) =>
  page.matches[position - page.offset];

export const messageKeyOf = (match: HistoryMatch) =>
  `msg-${String(match.messageIndex)}`;

/** Align reads to a message bucket with context before and after the hit. */
export const contextStartOf = (index: number) =>
  Math.max(0, Math.floor(index / 25) * 25 - 12);

export const historyTextOf = (message: ConversationMessage) => {
  if (message.kind === "tool") return message.output;
  return message.kind === "assistant" || message.kind === "person"
    ? message.text
    : undefined;
};

/** An index can point to different text after the executor rewrites history. */
export const matchesExcerpt = (
  source: string,
  { after, before, match, start }: HistoryMatch,
) =>
  start >= before.length &&
  source.slice(start - before.length, start + match.length + after.length) ===
    before + match + after;

export const holdsMatch = (
  messages: readonly ConversationMessage[],
  hit: HistoryMatch,
) => {
  const message = messages.find(({ id }) => id === messageKeyOf(hit));
  const source = message === undefined ? undefined : historyTextOf(message);
  return source !== undefined && matchesExcerpt(source, hit);
};

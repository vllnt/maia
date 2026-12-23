import { classifyClientError, type SessionHistoryMessage } from "@maiaos/sdk";
import { Effect } from "effect";

import { attemptNode, FAULT_MESSAGES, faultOf } from "../../connection";
import { type HostPage, makeResource } from "../../host";
import type { ConversationMessage, TurnState } from "../../preview-shell";
import { MATCH_PAGE } from "../../preview-shell/conversation/find";
import type { HistoryFindReader } from "../../preview-shell/frame";
import {
  failureDetailOf,
  markOf,
  reasonOf,
  type SessionEntry,
  statusOf,
  titleOf,
} from "../../session-state";
import { readPage } from "../../stream";
import { glyphOf, viewStatusOf, waitOf } from "../rows";

/** The images and files a person's message carried; absent ones stay out. */
const carried = (
  images: SessionHistoryMessage["images"],
  files: SessionHistoryMessage["files"],
) => ({
  ...(images === undefined ? {} : { images }),
  ...(files === undefined ? {} : { files }),
});

/** The title of a Session the page read, by id; none for one it did not. */
type TitleOf = (sessionId: string) => string | undefined;

/** What every kind of message keeps: that the Node cut it, and its turn. */
const marksOf = ({
  truncated,
  turnId,
}: Pick<SessionHistoryMessage, "truncated" | "turnId">) => ({
  ...(truncated ? { truncated } : {}),
  ...(turnId === undefined ? {} : { turnId }),
});

/**
 * One history message as the conversation shows it: the person's, a reply,
 * a tool the agent ran with its output, or the line where the executor
 * compacted the context.
 */
const messageOf = (message: SessionHistoryMessage): ConversationMessage => {
  const { files, images, index, role, text, toolName, toolOutcome } = message;
  const id = `msg-${String(index)}`;
  const named = marksOf(message);
  switch (role) {
    case "user":
      return { id, kind: "person", text, ...named, ...carried(images, files) };
    case "assistant":
      return { id, kind: "assistant", text, ...named };
    case "tool":
      return {
        id,
        kind: "tool",
        name: toolName ?? "Tool",
        output: text,
        ...named,
        ...(toolOutcome === undefined ? {} : { outcome: toolOutcome }),
      };
    case "compaction":
      return { id, kind: "receipt", text: "Context compacted" };
  }
};

/**
 * A message as the conversation shows it, led by one line naming the
 * Session whose context it carried when the Node says it carried a
 * handoff: the turns stay in that Session, never in the person's bubble.
 */
const messagesOf =
  (sourceTitle: TitleOf | undefined) =>
  (message: SessionHistoryMessage): readonly ConversationMessage[] => {
    const shown = messageOf(message);
    const { handoffFrom, index } = message;
    if (handoffFrom === undefined) return [shown];
    const title = sourceTitle?.(handoffFrom);
    return [
      {
        id: `handoff-${String(index)}`,
        kind: "receipt",
        text: `Context handed off from ${title === undefined ? `Session ${handoffFrom}` : `“${title}”`}`,
      },
      shown,
    ];
  };

/** A child Session's row in its parent's conversation. */
const childOf = ({ session, ...rest }: SessionEntry): ConversationMessage => ({
  id: `child-${session.id}`,
  kind: "child-session",
  session: {
    executor: glyphOf(session.executor?.kind),
    ...(session.executor === undefined
      ? {}
      : { executorId: session.executor.kind }),
    id: session.id,
    title: titleOf({ session, ...rest }),
  },
});

const oldestFirst = (left: SessionEntry, right: SessionEntry) =>
  left.session.createdAt.localeCompare(right.session.createdAt) ||
  left.session.id.localeCompare(right.session.id);

/**
 * A Session's transcript as the conversation shows it: the person's
 * messages, the replies and the tools the agent ran, in the Node's order,
 * then the Session's children,
 * oldest first. History messages carry no time or turn, so a child cannot
 * sit beside the message that started it (runtime ask 5.1): the children
 * follow the transcript. A handoff's line names its source by `sourceTitle`.
 */
export const conversationOf = (
  messages: readonly SessionHistoryMessage[],
  children: readonly SessionEntry[] = [],
  sourceTitle?: TitleOf,
): readonly ConversationMessage[] => [
  ...messages.flatMap(messagesOf(sourceTitle)),
  ...children.toSorted(oldestFirst).map(childOf),
];

const STEPS: Readonly<Record<string, string>> = {
  compacting: "Compacting context",
  starting: "Starting",
};

/** What the page knows of a Session's turn beyond its record. */
export type TurnSeen = {
  /** Whether the queue names a running turn (`turn.queue.list`). */
  readonly running?: boolean;
  /** Why the latest turn failed (`turn.show`). */
  readonly turnFailure?: string;
  /** The code of the latest turn's failure (`turn.show`). */
  readonly turnFailureCode?: string;
  /** The turn that runs now, by id. */
  readonly turnId?: string;
};

/**
 * Why a blocked Session stopped: the bucket's plain words, and the Node's
 * own words (the record's reason, else its latest turn's) for a details
 * view. The Node's words can be a raw error, so they never stand alone.
 */
const failureOf = (
  entry: SessionEntry,
  { turnFailure, turnFailureCode }: TurnSeen,
) => {
  const detail =
    failureDetailOf(entry) ?? (turnFailure === "" ? undefined : turnFailure);
  return {
    ...(detail === undefined ? {} : { detail }),
    kind: "failed" as const,
    reason: reasonOf(entry, turnFailureCode) ?? "",
  };
};

/**
 * What a Session's turn is doing, for the notice and the Stop button: a
 * question or approval it waits on, a failure and why, a pause for usage
 * limits, a running turn (from the record or the queue), or nothing.
 */
export const turnOf = (entry: SessionEntry, seen: TurnSeen = {}): TurnState => {
  const { running = false, turnId } = seen;
  const status = statusOf(entry.session);
  const wait = waitOf(entry);
  if (wait !== undefined)
    return {
      kind: "question",
      question: entry.session.prompt?.summary ?? reasonOf(entry) ?? "",
      wait,
    };
  if (markOf(entry) === "blocked") return failureOf(entry, seen);
  if (status === "rate_limited") return { kind: "paused" };
  if (running || viewStatusOf(entry) === "running") {
    const step = STEPS[status];
    return {
      kind: "working",
      ...(step === undefined ? {} : { step }),
      ...(turnId === undefined ? {} : { turnId }),
    };
  }
  return { kind: "idle" };
};

const findFault = (error: unknown): string => {
  const { code, kind } = classifyClientError(error, { mutation: false });
  if (code === "configuration_invalid")
    return "This Session’s history is unavailable.";
  if (kind === "not_found") return "This Session has no readable history yet.";
  if (code === "deadline_exceeded") return "The history read timed out.";
  const fault = faultOf(error);
  return fault === "busy"
    ? "The Node is busy. Try again."
    : FAULT_MESSAGES[fault];
};

/** Reads independently of the live tail, so a jump cannot replace or bloat its cache. */
export const historyFindOf = (
  sessionId: string,
  runtime: HostPage["runtime"],
): HistoryFindReader => ({
  around: (offset) =>
    makeResource(
      runtime,
      readPage(sessionId, offset).pipe(
        Effect.map(({ messages }) => conversationOf(messages)),
        Effect.mapError(findFault),
      ),
      { onDefect: FAULT_MESSAGES.offline },
    ),
  search: (query, offset) =>
    makeResource(
      runtime,
      attemptNode((client, options) =>
        client.searchSessionHistory(
          { limit: MATCH_PAGE, offset, query, sessionId },
          options,
        ),
      ).pipe(Effect.delay("200 millis"), Effect.mapError(findFault)),
      { onDefect: FAULT_MESSAGES.offline },
    ),
  sessionId,
});

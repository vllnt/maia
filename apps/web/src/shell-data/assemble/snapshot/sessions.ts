import { sessionSettingsChangeInPlace } from "@maiaos/sdk";

import type { QueuedMessage, TranscriptRead } from "../../../preview-shell";
import type {
  ConversationMessage,
  Picker,
  TurnState,
} from "../../../preview-shell";
import type { SessionEntry } from "../../../session-state";
import { conversationOf, turnOf } from "../../catalog";
import { withSettled } from "../../requests";
import { managerOf, type TurnWords } from "../../rows";

import {
  allEntries,
  type ById,
  childrenOf,
  type LiveSnapshot,
  type LiveTranscript,
} from "./snapshot";

/** What a Session runs on, with the containment and permission mode the Node fixed at its creation. */
/** A Claude Code or Codex Session takes a new model and effort from its next turn (`session.settings.set`). */
const changeableOf = ({ executor }: SessionEntry["session"]) =>
  executor !== undefined && sessionSettingsChangeInPlace(executor.kind)
    ? { changeable: { effort: true, model: true } }
    : {};

const pickerOf = ({ session }: SessionEntry): Picker => ({
  ...changeableOf(session),
  ...(session.containment === undefined
    ? {}
    : { containment: session.containment }),
  effort: session.executor?.effort ?? "",
  ...(session.executor === undefined
    ? {}
    : {
        connectionId: session.executor.connectionId,
        executor: session.executor.kind,
      }),
  model: session.executor?.model ?? "",
  revision: session.revision,
  ...(session.permission === undefined
    ? {}
    : { permission: session.permission }),
  ...(session.mcpServers === undefined
    ? {}
    : { mcpServers: session.mcpServers }),
  ...(session.tools === undefined ? {} : { tools: session.tools }),
});

/**
 * How a transcript read went, for the view: the first read on its way, a
 * busy Node before any read (`busy`) or after one (`refreshing`, which keeps
 * what it shows), any other fault fails; none once the Node gave it.
 */
const readOf = ({
  fault,
  notYetRead,
}: LiveTranscript): TranscriptRead | undefined => {
  if (fault === undefined) return notYetRead === true ? "loading" : undefined;
  if (fault !== "busy") return "failed";
  return notYetRead === true ? "busy" : "refreshing";
};

/** The queue and how the read went of each transcript the page read, by Session id. */
const transcriptStates = (transcripts: readonly LiveTranscript[]) => {
  const queues: ById<readonly QueuedMessage[]> = Object.fromEntries(
    transcripts.map(({ queue, sessionId }) => [sessionId, queue ?? []]),
  );
  const reads: ById<TranscriptRead> = Object.fromEntries(
    transcripts.flatMap((transcript) => {
      const read = readOf(transcript);
      return read === undefined ? [] : [[transcript.sessionId, read] as const];
    }),
  );
  return { queues, reads };
};

/** Why the Session's latest turn failed, when the page read it. */
const failedTurnOf = (
  { session }: SessionEntry,
  results: ReadonlyMap<string, TurnWords>,
) => {
  const words =
    session.latestTurnState === "failed" && session.latestTurnId !== undefined
      ? results.get(session.latestTurnId)
      : undefined;
  if (words === undefined) return {};
  return typeof words === "string"
    ? { turnFailure: words }
    : { turnFailure: words.message, turnFailureCode: words.code };
};

const turnIdOf = (turnId: string | undefined) =>
  turnId === undefined ? {} : { turnId };

/** The turn and picker of every Session the page read, by Session id. */
const sessionStates = (
  entries: readonly SessionEntry[],
  transcripts: readonly LiveTranscript[],
  results: ReadonlyMap<string, TurnWords> = new Map(),
) => {
  const running = new Map(
    transcripts
      .filter((shown) => shown.running)
      .map((shown) => [shown.sessionId, shown.activeTurnId]),
  );
  const pickers: ById<Picker> = Object.fromEntries(
    entries.map((entry) => [entry.session.id, pickerOf(entry)]),
  );
  const turns: ById<TurnState> = Object.fromEntries(
    entries.map((entry) => [
      entry.session.id,
      turnOf(entry, {
        running: running.has(entry.session.id),
        ...failedTurnOf(entry, results),
        ...turnIdOf(running.get(entry.session.id)),
      }),
    ]),
  );
  return { pickers, turns };
};

/**
 * A transcript as its conversation shows it (`conversationOf`), with each
 * settled approval of the Session after the turn that asked (`withSettled`).
 */
const conversationIn =
  (
    entries: readonly SessionEntry[],
    sourceTitle: (sessionId: string) => string | undefined,
  ) =>
  ({ approvals, messages, sessionId }: LiveTranscript) =>
    withSettled(
      conversationOf(messages, childrenOf(entries, sessionId), sourceTitle),
      approvals,
    );

/**
 * The turn, picker and transcript of every Session the page read, by Session
 * id, and each Project's manager's under the Project id too: the Project's
 * chat is its manager's conversation.
 */
export const perSession = (
  live: LiveSnapshot,
  transcripts: readonly LiveTranscript[],
) => {
  const entries = allEntries(live);
  const { pickers, turns } = sessionStates(entries, transcripts, live.results);
  const { queues, reads } = transcriptStates(transcripts);
  const sourceTitle = (sessionId: string) =>
    entries.find(({ session }) => session.id === sessionId)?.session.title;
  const conversations: ById<readonly ConversationMessage[]> =
    Object.fromEntries(
      transcripts.map((transcript) => [
        transcript.sessionId,
        conversationIn(entries, sourceTitle)(transcript),
      ]),
    );
  live.projects.forEach(({ id }) => {
    const managerId = managerOf(live.byProject.get(id) ?? [])?.session.id;
    if (managerId === undefined) return;
    Object.assign(turns, { [id]: turns[managerId] });
    Object.assign(pickers, { [id]: pickers[managerId] });
    Object.assign(queues, { [id]: queues[managerId] ?? [] });
    if (reads[managerId] !== undefined) reads[id] = reads[managerId];
    conversations[id] =
      conversations[managerId] ??
      conversationOf([], childrenOf(entries, managerId));
  });
  return { conversations, pickers, queues, reads, turns };
};

import { useMemo } from "react";

import { Effect, Option, Stream } from "effect";

import {
  type Fault,
  FAULT_MESSAGES,
  followChanges,
  followSession,
  LOCAL_SHELL_NODE,
  retriedFault,
} from "../../../connection";
import {
  type Followed,
  useFollowed,
  useHost,
  type useSignInState,
  windowFocus,
} from "../../../host";
import type { Route, ShellFailure, ShellStatus } from "../../../preview-shell";
import { backgroundNotificationWake } from "../../../preview-shell/attention";
import { canFindHistory, hasHistory } from "../../../stream";
import {
  historyFindOf,
  isUnreachableRefresh,
  type LiveSnapshot,
  makeReadCache,
  readShownTranscript,
  shownTranscripts,
  snapshotOf,
  targetOf,
  transcriptSessionOf,
} from "../..";
import { missingOf, readOpened, withOpened } from "../../opened";

import { answerOf, NOTHING } from "./follow";

type SignIn = ReturnType<typeof useSignInState>;

/** How long the shell waits after an answer before it reads the Node again, while the change stream is down. */
const SNAPSHOT_EVERY = "10 seconds";

/** The snapshot and an opened record read again at every change the Node commits. */
const EVERY_CHANGE = followChanges({}, SNAPSHOT_EVERY);

/** The snapshot also reads again when the window regains focus; the stream reaches for the window once a read runs, never before. */
const SNAPSHOT_WAKE = Stream.merge(windowFocus, EVERY_CHANGE.wake);
const POLLED_SNAPSHOT_WAKE = Stream.merge(
  SNAPSHOT_WAKE,
  backgroundNotificationWake("30 seconds"),
);

/** How long the shell waits before it reads the open conversation's transcript again, while its stream is down. */
const TRANSCRIPT_EVERY = "3 seconds";

/** A transcript the Node held back for a fault `retriedFault` asks again for (busy, failed or offline): the read goes again every 3 seconds until it gives one; a denied, full or unavailable one waits for a change (D-398). */
export const heldBack = (shown: Option.Option<{ readonly fault?: Fault }>) =>
  Option.exists(
    shown,
    ({ fault }) => fault !== undefined && retriedFault(fault),
  );

/** The open transcript reads again at each new item of its Session; none reads with no Session. */
export const transcriptPaceOf = (sessionId?: string) =>
  sessionId === undefined
    ? {}
    : { ...followSession(sessionId, TRANSCRIPT_EVERY), unsettled: heldBack };

/** Where the shell stands: the sign-in first, then whether the Node answered. */
export const statusOf = (
  signIn: SignIn,
  answered: boolean,
  failed: boolean,
): ShellStatus => {
  if (signIn === "starting") return "starting";
  if (signIn !== "signed-in") return "signed-out";
  if (answered) return "ready";
  return failed ? "failed" : "loading";
};

/** Why the snapshot read failed, in the Node's words, with the Retry that reads again; none while it did not fail. */
export const failureOf = (
  state: Followed<unknown, Fault>["state"],
  retry: () => void,
): ShellFailure | undefined =>
  state.status === "failed"
    ? { retry, text: FAULT_MESSAGES[state.fault] }
    : undefined;

/** Whether the snapshot still shows its last answer while the Node stopped answering its reads (`ShellSource.unreachable`). */
export const unreachableOf = (state: Followed<unknown, Fault>["state"]) =>
  state.status === "ready" && isUnreachableRefresh(state.refreshFault);

/**
 * The Session whose transcript the centre shows for `route`: its id, whether
 * it holds a history to read, and whether Find can read one adopted before
 * its first Maia turn. None off a conversation.
 */
export const transcribedOf = (
  route: Route | undefined,
  live?: LiveSnapshot,
) => {
  const session = transcriptSessionOf(
    live === undefined ? undefined : targetOf(route, live),
  );
  return session === undefined
    ? undefined
    : {
        findable: canFindHistory(session),
        history: hasHistory(session),
        id: session.id,
      };
};

/**
 * The Session, Agent or Routine the address names when the snapshot's lists
 * lack it, read by its id as often as the snapshot: its own link opens it
 * wherever it sits in the lists. None while the lists hold it.
 */
const useOpened = (
  route: Route | undefined,
  live: LiveSnapshot | undefined,
) => {
  const missing = live === undefined ? undefined : missingOf(route, live);
  const id = missing?.id;
  const kind = missing?.kind;
  const program = useMemo(
    () =>
      id === undefined || kind === undefined
        ? NOTHING
        : readOpened({ id, kind }).pipe(Effect.map(Option.some)),
    [id, kind],
  );
  return answerOf(useFollowed(program, "offline", EVERY_CHANGE));
};

const useHistoryFind = (sessionId: string | undefined) => {
  const { runtime } = useHost();
  return useMemo(
    () =>
      sessionId === undefined ? undefined : historyFindOf(sessionId, runtime),
    [runtime, sessionId],
  );
};

/** The open transcript; until the first read answers, a Session with a history shows as not yet read, never as empty. */
const useTranscriptRead = (
  transcribed: ReturnType<typeof transcribedOf>,
  cache: ReturnType<typeof makeReadCache>,
) => {
  const id = transcribed?.id;
  const history = transcribed?.history === true;
  // The last transcript the Node gave whole: a busy read shows it again, marked busy.
  const program = useMemo(
    () =>
      id === undefined
        ? NOTHING
        : readShownTranscript(id, history, cache).pipe(Effect.map(Option.some)),
    [cache, history, id],
  );
  const pace = useMemo(() => transcriptPaceOf(id), [id]);
  const transcript = useFollowed(program, "offline", pace);
  return {
    transcript,
    transcripts: shownTranscripts(answerOf(transcript), id, history),
  };
};

/** The Node's snapshot at each change the Node commits and when the window regains focus; a Node without its live stream also reads on the background wake. */
const useSnapshot = (signedIn: boolean) => {
  const node = useHost().nodes?.current;
  const cache = useMemo(() => makeReadCache(), []);
  const program = useMemo(() => snapshotOf(cache, signedIn), [cache, signedIn]);
  const snapshot = useFollowed(program, "offline", {
    ...EVERY_CHANGE,
    wake: node?.live === false ? POLLED_SNAPSHOT_WAKE : SNAPSHOT_WAKE,
  });
  return { cache, nodeKey: node?.key ?? LOCAL_SHELL_NODE.key, snapshot };
};

/**
 * The Node's snapshot, with the record the address names read by its id
 * when the lists lack it, and the transcript of the conversation `route`
 * shows at each new item of its Session. While a stream is down they read
 * every 10 and every 3 seconds, as before the streams.
 */
export const useLiveReads = (signIn: SignIn, route: Route | undefined) => {
  const signedIn = signIn === "signed-in";
  const { cache, nodeKey, snapshot } = useSnapshot(signedIn);
  const listed = signedIn ? answerOf(snapshot) : undefined;
  const opened = useOpened(route, listed);
  const live = listed === undefined ? undefined : withOpened(listed, opened);
  const transcribed = transcribedOf(route, live);
  const historyFind = useHistoryFind(
    signedIn && transcribed?.findable === true ? transcribed.id : undefined,
  );
  const { transcript, transcripts } = useTranscriptRead(transcribed, cache);
  const refresh = () => {
    snapshot.refresh();
    transcript.refresh();
  };
  const failure = failureOf(snapshot.state, refresh);
  return {
    ...(failure === undefined ? {} : { failure }),
    historyFind,
    live,
    nodeKey,
    refresh,
    refreshSnapshot: snapshot.refresh,
    status: statusOf(signIn, live !== undefined, failure !== undefined),
    transcripts,
    unreachable: unreachableOf(snapshot.state),
  };
};

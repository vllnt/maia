"use client";

import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useState,
} from "react";

import {
  BOARD_AGGREGATE_TYPE,
  BOARD_TASK_AGGREGATE_TYPE,
  BOARD_THREAD_AGGREGATE_TYPE,
} from "@maiaos/protocol";
import { Effect, Fiber, Option, Stream } from "effect";

import { runInBrowser } from "../browser-store";
import {
  type Connection,
  type ConnectionState,
  type Fault,
  FAULT_MESSAGES,
  followChanges,
  followSession,
  LOCAL_SHELL_NODE,
  type Retriable,
  type WriteFailure,
} from "../connection";
import {
  type Command,
  HostProvider,
  type LiveSource as ScreenSource,
  type PageBuild,
  useBootScreen,
  useChannel,
  useCommand,
  useConnectionState,
  useFollowed,
  useHost,
  useLiveSource,
  useRetryNow,
  useSignInState,
  useUnconfirmedSignOut,
  whenShown,
  windowFocus,
} from "../host";
import {
  type AttachmentPort,
  type BadgeSetter,
  type MenuBinder,
  pathOf,
  type QueuePort,
  type Route,
  routeOfSegments,
  type ShellBoot,
  type ShellFailure,
  type ShellSource,
  ShellSourceProvider,
  type ShellStatus,
  type StartedSession,
} from "../preview-shell";
import { type AgentEntry, AgentListProvider } from "../preview-shell/agents";
import { backgroundNotificationWake } from "../preview-shell/attention";
import type {
  SendOptions,
  SendOutcome,
  WriteOutcome,
} from "../preview-shell/conversation";
import type { PickerOffer } from "../preview-shell/conversation/picker";
import {
  type GoalOutcome,
  type GoalSource,
  GoalSourceProvider,
  mergeGoalBoards,
} from "../preview-shell/goals";
import {
  useReplace,
  useShellPath,
  useShellSegments,
} from "../preview-shell/navigation";
import {
  NodeSwitchProvider,
  type NodeSwitchView,
} from "../preview-shell/node-switch";
import { needsOnboarding, readDismissed } from "../preview-shell/onboarding";
import {
  type RoutineBoard,
  RoutineBoardProvider,
} from "../preview-shell/routines";
import {
  SCREENS,
  type SectionCounts,
  type SettingsData,
  SettingsSourceProvider,
} from "../preview-shell/settings";
import { FleetHealthProvider } from "../preview-shell/settings/machines";
import { canFindHistory, hasHistory } from "../stream";
import {
  archiveCurrent,
  markRead,
  pinCurrent,
  renameCurrent,
  settingsCurrent,
  setUsageLimit,
  snoozeSession,
  unarchiveCurrent,
} from "../threads";

import {
  agentEntriesOf,
  attentionOf,
  type LiveSnapshot,
  type LiveTranscript,
  routineEntriesOf,
  shellDataOf,
  standInPathOf,
  workspacesOf,
} from "./assemble";
import {
  FILE_UNREAD,
  NO_SESSION_YET,
  readAttachedFile,
  readAttachmentPolicy,
  readFiles,
} from "./attachments";
import { executorOf } from "./catalog";
import { LiveChanges } from "./changes";
import {
  readMustRead,
  settleInbox,
  snoozeInbox,
  startGoal,
  stopTurn,
} from "./commands";
import { readConfirmation, respondToConfirmation } from "./confirmations";
import { controlPortOf, type Fork } from "./control";
import { historyFindOf } from "./conversation";
import { type EditorHost, editorPortOf } from "./editor";
import {
  goalBoardOf,
  type GoalProgram,
  goalProgramOf,
  type GoalThread,
  taskOf,
} from "./goals";
import {
  applyFleetUpdate,
  EMPTY_FLEET,
  hostSource,
  LiveFleetHealth,
  pickerLoadOf,
} from "./machines";
import { LiveNodes, OPEN_PARAMETER } from "./nodes";
import { missingOf, readOpened, withOpened } from "./opened";
import { makePickerSource, withThisMachineLoad } from "./picker";
import {
  isUnreachableRefresh,
  makeReadCache,
  readGoalThread,
  readShownTranscript,
  shownTranscripts,
  snapshotOf,
} from "./read";
import { resultLineOf } from "./rows";
import {
  changeQueued,
  messageTo,
  queuedText,
  type Sent,
  tellingFailure,
} from "./send";
import {
  readSettings,
  sectionCountsOf,
  SETTINGS_PACE,
  settingsDataOf,
  type SettingsReading,
} from "./settings";
import {
  controlSessionOf,
  targetOf,
  transcriptIdOf,
  transcriptSessionOf,
} from "./target";
import { LiveUpdateCard } from "./update-card";
import { levelUsageOf, LiveUsageScope, type UsageLevels } from "./usage-stats";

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

/** The open transcript reads again at each new item of its Session; none reads with no Session. */
const transcriptPaceOf = (sessionId: string | undefined) =>
  sessionId === undefined
    ? {}
    : { ...followSession(sessionId, TRANSCRIPT_EVERY), unsettled: heldBack };

/** A transcript the Node held back (busy, or failed): the read goes again every 3 seconds until it gives one. */
const heldBack = (shown: Option.Option<{ readonly fault?: Fault }>) =>
  Option.exists(shown, ({ fault }) => fault !== undefined);

/** A read that has nothing to read: the opened record or the transcript of no Session. */
const NOTHING = Effect.succeed(Option.none());

/** How the Node took a message, for the bubble: a start started a turn. */
const deliveryOf = (
  sent: Sent,
): Extract<SendOutcome, { readonly status: "accepted" }> => {
  if (typeof sent === "string") return { delivery: sent, status: "accepted" };
  return "delivery" in sent
    ? { ...sent, status: "accepted" }
    : { delivery: "started", status: "accepted" };
};

/** Where the page goes after a message started a Session from a New Session page; nowhere otherwise. */
const routeAfter = (route: Route, value: unknown): Route | undefined =>
  route.kind === "new-session" &&
  typeof value === "object" &&
  value !== null &&
  "sessionId" in value &&
  typeof value.sessionId === "string"
    ? {
        kind: "session",
        projectId: route.projectId,
        sessionId: value.sessionId,
        workspaceId: route.workspaceId,
      }
    : undefined;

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
  const opened = useFollowed(program, "offline", EVERY_CHANGE);
  return opened.state.status === "ready"
    ? Option.getOrUndefined(opened.state.value)
    : undefined;
};

const useHistoryFind = (sessionId: string | undefined, signedIn: boolean) => {
  const { runtime } = useHost();
  return useMemo(
    () =>
      sessionId === undefined || !signedIn
        ? undefined
        : historyFindOf(sessionId, runtime),
    [runtime, sessionId, signedIn],
  );
};

const useTranscriptRead = (
  transcriptId: string | undefined,
  history: boolean,
  cache: ReturnType<typeof makeReadCache>,
) => {
  // The last transcript the Node gave whole: a busy read shows it again, marked busy.
  const transcriptProgram = useMemo(
    () =>
      transcriptId === undefined
        ? NOTHING
        : readShownTranscript(transcriptId, history, cache).pipe(
            Effect.map(Option.some),
          ),
    [cache, history, transcriptId],
  );
  const transcriptPace = useMemo(
    () => transcriptPaceOf(transcriptId),
    [transcriptId],
  );
  const transcript = useFollowed(transcriptProgram, "offline", transcriptPace);
  // Until the first read answers, a Session with a history shows as not yet read, never as empty.
  const transcripts = shownTranscripts(
    transcript.state.status === "ready"
      ? Option.getOrUndefined(transcript.state.value)
      : undefined,
    transcriptId,
    history,
  );
  return { transcript, transcripts };
};

/**
 * The Node's snapshot at each change the Node commits and when the window
 * regains focus, with the record the address names read by its id when the
 * lists lack it, and the transcript of the conversation `route` shows at
 * each new item of its Session. While a stream is down they read every 10
 * and every 3 seconds, as before the streams.
 */
const useLiveReads = (
  signIn: ReturnType<typeof useSignInState>,
  route: Route | undefined,
) => {
  const signedIn = signIn === "signed-in";
  const { nodes } = useHost();
  const node = nodes?.current;
  const polled = node?.live === false;
  const cache = useMemo(() => makeReadCache(), []);
  const snapshotProgram = useMemo(
    () => snapshotOf(cache, signedIn),
    [cache, signedIn],
  );
  const snapshot = useFollowed(snapshotProgram, "offline", {
    ...EVERY_CHANGE,
    wake: polled ? POLLED_SNAPSHOT_WAKE : SNAPSHOT_WAKE,
  });
  const listed =
    signedIn && snapshot.state.status === "ready"
      ? Option.getOrUndefined(snapshot.state.value)
      : undefined;
  const opened = useOpened(route, listed);
  const live = listed === undefined ? undefined : withOpened(listed, opened);
  const transcribed = transcriptSessionOf(
    live === undefined ? live : targetOf(route, live),
  );
  const transcriptId = transcribed?.id;
  const history = transcribed !== undefined && hasHistory(transcribed);
  const historyFind = useHistoryFind(
    transcribed !== undefined && canFindHistory(transcribed)
      ? transcriptId
      : undefined,
    signedIn,
  );
  const { transcript, transcripts } = useTranscriptRead(
    transcriptId,
    history,
    cache,
  );
  const refresh = () => {
    snapshot.refresh();
    transcript.refresh();
  };
  const fault =
    snapshot.state.status === "failed" ? snapshot.state.fault : undefined;
  return {
    ...(fault === undefined
      ? {}
      : { failure: { retry: refresh, text: FAULT_MESSAGES[fault] } }),
    historyFind,
    live,
    nodeKey: node?.key ?? LOCAL_SHELL_NODE.key,
    refresh,
    status: statusOf(signIn, live !== undefined, fault),
    transcripts,
    unreachable:
      snapshot.state.status === "ready" &&
      isUnreachableRefresh(snapshot.state.refreshFault),
  };
};

/**
 * The Node's settings every 30 seconds while a Settings page is open: the
 * parts side by side in one pass. The last answer stays until the next.
 */
const useSettingsReads = (open: boolean) => {
  const source = useMemo(
    (): ScreenSource<Option.Option<SettingsReading>, Fault> => ({
      ...SETTINGS_PACE,
      onDefect: "offline",
      read: open ? readSettings.pipe(Effect.map(Option.some)) : NOTHING,
    }),
    [open],
  );
  const followed = useLiveSource(source);
  return followed.state.status === "ready"
    ? Option.getOrUndefined(followed.state.value)
    : undefined;
};

/**
 * What the picker offers, from the Node every 60 seconds while the page is
 * signed in: accounts, models, efforts, permissions and machines. None
 * before the first answer, so the picker keeps the snapshot's offer.
 */
const usePickerOffer = (signedIn: boolean) => {
  const picker = useMemo(() => makePickerSource(), []);
  const source = useMemo(
    (): ScreenSource<Option.Option<PickerOffer>, Fault> => ({
      ...picker,
      read: signedIn ? picker.read.pipe(Effect.map(Option.some)) : NOTHING,
    }),
    [picker, signedIn],
  );
  const followed = useLiveSource(source);
  const offer =
    followed.state.status === "ready"
      ? Option.getOrUndefined(followed.state.value)
      : undefined;
  const load = usePickerLoad(offer?.machines !== undefined);
  return offer === undefined ? undefined : withThisMachineLoad(offer, load);
};

type HostRead = Effect.Success<typeof hostSource.read>;

/**
 * This machine's CPU load for the picker's machine segment: the host read
 * (every 5 seconds while the page shows) runs while the offer lists
 * machines alone; the picker shows the load unknown until it answers.
 */
const usePickerLoad = (wanted: boolean) => {
  const source = useMemo(
    (): ScreenSource<Option.Option<HostRead>, Fault> => ({
      ...hostSource,
      read: wanted ? hostSource.read.pipe(Effect.map(Option.some)) : NOTHING,
    }),
    [wanted],
  );
  const followed = useLiveSource(source);
  return pickerLoadOf(
    followed.state.status === "ready"
      ? Option.getOrUndefined(followed.state.value)?.status
      : undefined,
  );
};

/** Settings from the Node's last settings read and the snapshot, for one Workspace. */
const settingsOf = (
  reading: Parameters<typeof settingsDataOf>[0],
  live: LiveSnapshot,
  {
    counts,
    workspaceId,
  }: {
    readonly counts: SectionCounts;
    readonly workspaceId: string;
  },
): SettingsData => {
  const workspaces = workspacesOf(live);
  const ids = new Set(
    workspaces.find(({ id }) => id === workspaceId)?.projectIds ?? [],
  );
  return settingsDataOf(reading, {
    counts,
    now: live.readAt,
    projects: live.projects.filter(({ id }) => ids.has(id)),
    ...(live.usage === undefined ? {} : { usage: live.usage }),
    workspaceId,
    workspaces: workspaces.map(({ id, name }) => ({ id, name })),
  });
};

/** The open goal's thread reads again at each change of a board, task or thread; every 10 seconds while the change stream is down. */
const THREAD_PACE = followChanges(
  {
    types: [
      BOARD_AGGREGATE_TYPE,
      BOARD_TASK_AGGREGATE_TYPE,
      BOARD_THREAD_AGGREGATE_TYPE,
    ],
  },
  "10 seconds",
);

/** The goal the address opens, as a page or in its drawer over a list (`w/<ws>/goals/<id>`). */
const goalIdOf = (pathname: string) => {
  const route = routeOfSegments(pathname.split("/").filter(Boolean).slice(1));
  return route?.kind === "goal" ? route.goalId : undefined;
};

/** The open goal's task and thread (`board.task.show`) while the Node holds that goal. */
const useGoalThread = (live: LiveSnapshot | undefined, goalId?: string) => {
  const known =
    goalId !== undefined &&
    live?.boards !== undefined &&
    taskOf(live.boards, goalId) !== undefined;
  const program = useMemo(
    () =>
      known ? readGoalThread(goalId).pipe(Effect.map(Option.some)) : NOTHING,
    [goalId, known],
  );
  const thread = useFollowed(program, "offline", THREAD_PACE);
  return thread.state.status === "ready"
    ? Option.getOrUndefined(thread.state.value)
    : undefined;
};

/**
 * Runs one command that tells its caller how the Node took it, then reads
 * the Node again. The program tells both outcomes itself: `command.run`
 * answers its last run alone, and a later run must not leave this caller
 * waiting.
 */
const runWithOutcome =
  ({
    command,
    refresh,
  }: {
    readonly command: Command<unknown>;
    readonly refresh: () => void;
  }) =>
  <TFailure extends WriteFailure>(
    program: Effect.Effect<unknown, TFailure, Connection>,
    onOutcome?: (outcome: WriteOutcome) => void,
  ) => {
    command.run(
      tellingFailure(
        program.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              onOutcome?.({ status: "done" });
              refresh();
            }),
          ),
        ),
        ({ text }) => {
          onOutcome?.({ status: "failed", text });
        },
      ),
    );
  };

/**
 * Runs a goal change and tells `onOutcome` how the Node took it, then reads
 * the Node again. A new task filed whose assignment failed comes back
 * `filed`; when the Node never answered that assignment, `again` sends it
 * once more under its first command id.
 */
const runGoal =
  (parts: {
    readonly command: Command<unknown>;
    readonly refresh: () => void;
  }) =>
  (program: GoalProgram, onOutcome: (outcome: GoalOutcome) => void): void => {
    parts.command.run(
      tellingFailure(
        program.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              onOutcome({ status: "done" });
              parts.refresh();
            }),
          ),
        ),
        ({ again, filed, text, unanswered }) => {
          if (filed === undefined) {
            onOutcome({ status: "failed", text });
            return;
          }
          parts.refresh();
          const retry =
            unanswered === true && again !== undefined
              ? again.pipe(
                  Effect.mapError((failure) => ({ ...failure, filed })),
                )
              : undefined;
          onOutcome({
            goalId: filed,
            status: "filed",
            text,
            ...(retry === undefined
              ? {}
              : {
                  again: (next: (outcome: GoalOutcome) => void) => {
                    runGoal(parts)(retry, next);
                  },
                }),
          });
        },
      ),
    );
  };

type GoalParts = {
  /** Whether the host sends `board.task.update` (`HostPage.taskUpdates`). */
  readonly canUpdate: boolean;
  readonly command: Command<unknown>;
  readonly live: LiveSnapshot;
  readonly refresh: () => void;
  /** Each create line draft's command id (`GoalContext.submissions`), kept across reads. */
  readonly submissions: WeakMap<object, string>;
  readonly thread?: GoalThread;
  readonly transcripts: readonly LiveTranscript[];
};

/**
 * The goal views' source over one snapshot: each Workspace's Project goals
 * from the Node, and each change as a command, which the Node takes or
 * refuses with its reason. A refused board read shows no goals and refuses
 * each add, never a goal the browser keeps alone.
 */
const goalSourceOf = ({
  canUpdate,
  command,
  live,
  refresh,
  submissions,
  thread,
  transcripts,
}: GoalParts): GoalSource => {
  const { agents, byProject, readAt, usage } = live;
  const boards = live.boards ?? [];
  const boardIn = (workspaceId: string) => {
    const data = shellDataOf(live, workspaceId, transcripts);
    const ids = new Set(data.projects.map(({ id }) => id));
    return goalBoardOf(
      boards.filter(({ projectId }) => ids.has(projectId)),
      {
        data,
        entries: [...byProject.values()].flat(),
        readAt,
        ...(thread === undefined ? {} : { thread }),
      },
    );
  };
  const executor = executorOf(usage);
  return {
    boardOf: (workspaceId, local) =>
      mergeGoalBoards(local, boardIn(workspaceId)),
    canUpdate,
    change: (workspaceId, change, onOutcome) => {
      const program = goalProgramOf(change, {
        agentIds: new Set((agents ?? []).map(({ id }) => id)),
        board: boardIn(workspaceId),
        boards,
        ...(executor === undefined ? {} : { executor }),
        start: startGoal,
        submissions,
      });
      // A caller that keeps a draft hears the outcome; the rest leave a
      // refusal to the rail.
      if (onOutcome === undefined) command.run(program, refresh);
      else runGoal({ command, refresh })(program, onOutcome);
    },
    projectsOf: (workspaceId) =>
      shellDataOf(live, workspaceId).projects.map(({ id, name }) => ({
        id,
        name,
      })),
  };
};

type SourceParts = {
  readonly command: Command<unknown>;
  readonly fork: Fork;
  readonly historyFind?: ShellSource["historyFind"];
  readonly host: EditorHost;
  readonly live: LiveSnapshot;
  readonly nodeKey: string;
  /** The picker's offer from the Node; absent keeps the snapshot's. */
  readonly offer?: PickerOffer;
  readonly refresh: () => void;
  /** Moves to an in-app address in place of this one (`useReplace`). */
  readonly replace: (href: string) => void;
  /** The last background start, and where the next one goes. */
  readonly started: StartedState;
  /** The transcript the centre shows, or the one it waits for (`shownTranscripts`); none off a conversation. */
  readonly transcripts: readonly LiveTranscript[];
  /** Whether the Node's last read failed after it had answered (`ShellSource.unreachable`). */
  readonly unreachable: boolean;
};

/** The queue over the composer: each change says whether the Node made it, then the page reads again; an edit first reads the whole text. */
const queuePortOf = ({
  command,
  refresh,
}: Pick<SourceParts, "command" | "refresh">): QueuePort => ({
  change: (_on, { change, queued }, onOutcome) => {
    runWithOutcome({ command, refresh })(
      changeQueued({ revision: queued.revision, turnId: queued.id }, change),
      onOutcome,
    );
  },
  text: (_on, turnId, onText) => {
    command.run(
      tellingFailure(
        queuedText(turnId).pipe(
          Effect.tap((read) =>
            Effect.sync(() => {
              onText({ status: "done", ...read });
            }),
          ),
        ),
        ({ text }) => {
          onText({ status: "failed", text });
        },
      ),
    );
  },
});

type SendParts = Pick<
  SourceParts,
  "command" | "live" | "refresh" | "replace" | "started"
> & { readonly executor?: string };

/**
 * Sends a message on a route: a turn of the Session it reaches, queued or
 * steering by `mode`, or the Sessions `start` names. `onOutcome` hears how
 * the Node took it, and a refusal's Retry runs the same write again under
 * its first command id.
 */
const sendWith =
  ({ command, executor, live, refresh, replace, started }: SendParts) =>
  (
    on: Route,
    text: string,
    { attachments = [], mode = "queue", onOutcome, start }: SendOptions = {},
  ): boolean => {
    const reached = targetOf(on, live);
    if (reached === undefined || text.trim() === "") return false;
    const run = (program: Effect.Effect<Sent, Retriable<Sent>, Connection>) => {
      command.run(
        tellingFailure(program, ({ again, text: why, unanswered }) => {
          onOutcome?.({
            retry: () => {
              run(again);
            },
            status: "failed",
            text: why,
            ...(unanswered === true ? { unanswered } : {}),
          });
        }).pipe(
          Effect.tap((sent) =>
            Effect.sync(() => {
              onOutcome?.(deliveryOf(sent));
            }),
          ),
        ),
        (value) => {
          refresh();
          const next = routeAfter(on, value);
          if (next === undefined) return;
          // A start in the background keeps the page on its next draft and says where the Session went.
          if (start?.background === true)
            started.set({ route: next, title: resultLineOf(text) });
          else replace(pathOf(next));
        },
      );
    };
    run(
      messageTo(reached, text, {
        attachments,
        mode,
        starts: start?.starts ?? [executor === undefined ? {} : { executor }],
      }),
    );
    return true;
  };

/** What a route's Session takes, and a reader for the files a person picks. */
const attachmentPortOf = (fork: Fork, live: LiveSnapshot): AttachmentPort => ({
  file: (on, sha256, onFile) => {
    const id = transcriptIdOf(targetOf(on, live));
    if (id === undefined) onFile({ status: "failed", text: FILE_UNREAD });
    else fork(readAttachedFile(id, sha256), onFile);
  },
  policy: (on, onPolicy) => {
    const id = transcriptIdOf(targetOf(on, live));
    if (id === undefined) onPolicy({ status: "failed", text: NO_SESSION_YET });
    else fork(readAttachmentPolicy(id), onPolicy);
  },
  read: (files, onRead) => {
    fork(readFiles(files), onRead);
  },
});

/** The shell's source over one snapshot, with the reader of files a message carries. */
const sourceWithFiles = (parts: SourceParts): ShellSource => ({
  ...sourceOf(parts),
  attachments: attachmentPortOf(parts.fork, parts.live),
  historyFind: parts.historyFind,
});

/** The shell's source over one snapshot: each Workspace's data from the Node, and the commands. */
/** Stops the running turn of the conversation a route shows (`stopTurn`). */
const stopOf =
  ({
    command,
    live,
    refresh,
  }: Pick<SourceParts, "command" | "live" | "refresh">): ShellSource["stop"] =>
  (on, turnId, onOutcome) => {
    const id = transcriptIdOf(targetOf(on, live));
    if (id === undefined) {
      onOutcome?.({ status: "failed", text: "Nothing runs here to stop." });
      return;
    }
    runWithOutcome({ command, refresh })(stopTurn(id, turnId), onOutcome);
  };

/** Runs one command; a refusal tells `onFailed` the Node's words, a success `onDone`, and the page reads the Node again either way. */
const runTelling =
  ({ command, refresh }: Pick<SourceParts, "command" | "refresh">) =>
  (
    program: Effect.Effect<unknown, WriteFailure, Connection>,
    onFailed: (text: string) => void,
    onDone?: () => void,
  ) => {
    command.run(
      program.pipe(
        Effect.tapError(({ text }) =>
          Effect.sync(() => {
            onFailed(text);
          }),
        ),
      ),
      () => {
        onDone?.();
        refresh();
      },
    );
  };

/** Pin, Rename, Restore and the next turn's model and effort, each at the revision the Node holds now. */
const sessionEditsOf = (
  { command, fork, refresh }: Pick<SourceParts, "command" | "fork" | "refresh">,
  run: ReturnType<typeof runTelling>,
): NonNullable<ShellSource["sessions"]> => ({
  pin: (sessionId, pinned, onFailed) => {
    run(pinCurrent(sessionId, pinned), onFailed);
  },
  // Its own fiber, off the page's command: a Session in a hidden tab reads
  // unread until the person sees it, and a refused mark says nothing.
  read: (sessionId) =>
    fork(
      Effect.ignore(Effect.andThen(whenShown, markRead(sessionId))),
      refresh,
    ),
  rename: (sessionId, title, onFailed) => {
    run(renameCurrent(sessionId, title), onFailed);
  },
  settings: (sessionId, change, { onDone, onFailed }) => {
    command.run(
      settingsCurrent(sessionId, change).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            onDone();
            refresh();
          }),
        ),
        Effect.tapError(({ text }) =>
          Effect.sync(() => {
            onFailed(text);
            refresh();
          }),
        ),
      ),
    );
  },
  snooze: (sessionId, until, { onDone, onFailed }) => {
    run(snoozeSession(sessionId, until), onFailed, onDone);
  },
  unarchive: (sessionId, onFailed) => {
    run(unarchiveCurrent(sessionId), onFailed);
  },
  usageLimit: ({ action, sessionId, turnId }, onFailed) => {
    run(setUsageLimit(sessionId, turnId, action), onFailed);
  },
});

/**
 * The Node's Inbox item commands: a bot proposal's read and answer
 * (`inbox.show`, `inbox.respond`), a must-read text, Done and Snooze.
 */
const inboxPortOf = (
  fork: Fork,
  run: ReturnType<typeof runTelling>,
): NonNullable<ShellSource["inbox"]> => ({
  confirm: (reply, onFailed, onDone) => {
    run(respondToConfirmation(reply), onFailed, onDone);
  },
  confirmation: (itemId, onRead) => {
    fork(readConfirmation(itemId), onRead);
  },
  read: (itemId, onText) => {
    fork(readMustRead(itemId), onText);
  },
  settle: (item, onFailed) => {
    run(settleInbox(item), onFailed);
  },
  snooze: (item, until, onFailed) => {
    run(snoozeInbox(item, until), onFailed);
  },
});

const sourceOf = ({
  command,
  fork,
  host,
  live,
  nodeKey,
  offer,
  refresh,
  replace,
  started,
  transcripts,
  unreachable,
}: SourceParts): ShellSource => {
  const executor = executorOf(live.usage);
  const run = runTelling({ command, refresh });
  const attention = attentionOf(live);
  const editor = editorPortOf(fork, host);
  return {
    ...(attention === undefined ? {} : { attention }),
    archive: (sessionId, onFailed, onDone) => {
      run(archiveCurrent(sessionId), onFailed, onDone);
    },
    control: controlPortOf({
      fork,
      refresh,
      sessionOf: (route) => controlSessionOf(targetOf(route, live)),
    }),
    dataOf: (workspaceId) => ({
      ...shellDataOf(
        live,
        workspaceId ?? workspaceIn(undefined, live),
        transcripts,
      ),
      ...(offer === undefined ? {} : { pickerOptions: offer }),
    }),
    ...(editor === undefined ? {} : { editor }),
    inbox: inboxPortOf(fork, run),
    nodeKey,
    now: new Date(live.readAt).toISOString(),
    queue: queuePortOf({ command, refresh }),
    refresh,
    ...(unreachable ? { unreachable } : {}),
    ...(command.state.status === "failed" && command.state.text !== ""
      ? { notice: command.state.text }
      : {}),
    send: sendWith({
      command,
      ...(executor === undefined ? {} : { executor }),
      live,
      refresh,
      replace,
      started,
    }),
    sessions: sessionEditsOf({ command, fork, refresh }, run),
    ...(started.value === undefined
      ? {}
      : { started: { ...started.value, dismiss: started.clear } }),
    stop: stopOf({ command, live, refresh }),
  };
};

/**
 * The page's command, and a fork that runs never-failing programs in the
 * page's runtime, one fiber each, so no read drops another's answer.
 */
const useCommands = () => {
  const command = useCommand<unknown>();
  const host = useHost();
  const { runtime } = host;
  const fork = useCallback<Fork>(
    (program, onDone) => {
      const fiber = runtime.runFork(
        program.pipe(
          Effect.flatMap((value) =>
            Effect.sync(() => {
              onDone(value);
            }),
          ),
        ),
      );
      return () => {
        Effect.runFork(Fiber.interrupt(fiber));
      };
    },
    [runtime],
  );
  return { command, fork, host };
};

type BackgroundStart = Omit<StartedSession, "dismiss">;

type StartedState = {
  readonly clear: () => void;
  readonly set: (started: BackgroundStart) => void;
  readonly value?: BackgroundStart;
};

/** The last Session a background start opened, kept for the page's "Started … · Open". */
const useStarted = (): StartedState => {
  const [value, setValue] = useState<BackgroundStart>();
  return {
    clear: () => {
      setValue(undefined);
    },
    set: setValue,
    ...(value === undefined ? {} : { value }),
  };
};

/** What the live reader gives the shell: where it stands, and the sources once the Node answered. */
type LiveParts = {
  readonly agents?: readonly AgentEntry[];
  /** Why the Node's first read failed, and its Retry, while `status` is `failed`. */
  readonly failure?: ShellFailure;
  readonly goals?: GoalSource;
  /** The clock of the Node's last read (ISO). */
  readonly now?: string;
  readonly routines?: RoutineBoard;
  /** The Node's settings, once a Settings page read them. */
  readonly settings?: SettingsData;
  readonly source?: ShellSource;
  readonly status: ShellStatus;
  /** The usage views' levels, found in the Node's last snapshot. */
  readonly usage?: UsageLevels;
};

/** The usage views' levels over one snapshot of the Node. */
const usageLevelsOf = (live: LiveSnapshot): UsageLevels => {
  const snapshot = { ...live, workspaces: workspacesOf(live) };
  return { of: (level) => levelUsageOf(snapshot, level), readAt: live.readAt };
};

/** The page's link to its Node and its Retry now, as the connection gives them. */
type LiveLink = {
  readonly retryNow: () => void;
  readonly state: ConnectionState;
};

/**
 * The source with the page's link on it while the link is not connected:
 * the bar and the banner over the composer show it, and Retry now ends the
 * link's waits and reads the Node again.
 */
const withLink = (
  link: LiveLink | undefined,
  source: ShellSource,
): ShellSource =>
  link === undefined || link.state.kind === "connected"
    ? source
    : {
        ...source,
        link: link.state,
        retryNow: () => {
          link.retryNow();
          source.refresh?.();
        },
      };

/** Hands the shell how the page's link to its Node stands (`useConnectionState`), and its Retry now. */
const LiveLinkState = ({
  onLink,
}: {
  readonly onLink: (link: LiveLink) => void;
}) => {
  const state = useConnectionState();
  const retryNow = useRetryNow();
  useEffect(() => {
    onLink({ retryNow, state });
  }, [onLink, retryNow, state]);
  return null;
};

/** Hands the shell whether the Node left this tab's last sign-out unconfirmed: the bar says so. */
const LiveUnconfirmedSignOut = ({
  onUnconfirmed,
}: {
  readonly onUnconfirmed: (unconfirmed: boolean) => void;
}) => {
  const unconfirmed = useUnconfirmedSignOut();
  useEffect(() => {
    onUnconfirmed(unconfirmed);
  }, [onUnconfirmed, unconfirmed]);
  return null;
};

/** Hands the shell the boot screen while a shell hosting the page has no Node; none otherwise. */
const LiveBoot = ({
  onBoot,
}: {
  readonly onBoot: (boot?: ShellBoot) => void;
}) => {
  const boot = useBootScreen();
  useEffect(() => {
    onBoot(boot);
  }, [boot, onBoot]);
  return null;
};

/** The build the page runs, and the native menu bar and app badge of a shell hosting it. */
type ShellBuild = PageBuild & {
  readonly bindMenu?: MenuBinder;
  readonly setBadge?: BadgeSetter;
};

/** Hands the shell the release channel the bar badges, a dev Node's checkout, what About names and a shell's menu bar. */
const LiveChannel = ({
  onChannel,
}: {
  readonly onChannel: (build: ShellBuild) => void;
}) => {
  const { about, channel, checkout } = useChannel();
  const { runtime, shell } = useHost();
  useEffect(() => {
    onChannel({
      about,
      channel,
      ...(checkout === undefined ? {} : { checkout }),
      ...(shell === undefined
        ? {}
        : {
            bindMenu: (menus, run) => {
              runtime.runFork(shell.bindMenu(menus, run));
            },
            setBadge: (count) => {
              runtime.runFork(shell.setBadge(count));
            },
          }),
    });
  }, [about, channel, checkout, onChannel, runtime, shell]);
  return null;
};

/** The build before the host answers: Stable, with nothing for About. */
const NO_BUILD: PageBuild = { about: {}, channel: "stable" };

/** Where the shell stands: the sign-in first, then whether the Node answered. */
const statusOf = (
  signIn: ReturnType<typeof useSignInState>,
  answered: boolean,
  fault: Fault | undefined,
): ShellStatus => {
  if (signIn === "starting") return "starting";
  if (signIn !== "signed-in") return "signed-out";
  if (answered) return "ready";
  return fault === undefined ? "loading" : "failed";
};

/** The Workspace the route names; the Node's first one outside a Workspace (Settings). */
const workspaceIn = (route: Route | undefined, live: LiveSnapshot) =>
  route !== undefined && "workspaceId" in route
    ? route.workspaceId
    : (workspacesOf(live)[0]?.id ?? "");

/** Whether the address asks for New Session once the Node answers (a pick of a Node from New Session). */
const opensNewSession = () =>
  new URLSearchParams(globalThis.location.search).get(OPEN_PARAMETER) ===
  "new-session";

/**
 * `/preview` names no page: once the Node answered, a Node with no Project
 * opens onboarding first, unless this browser dismissed it; any other opens
 * its first Workspace, at New Session when the address asks for it. When a
 * route sits on the stand-in Workspace and real Workspaces replace it, the
 * address moves to the real Workspace in place.
 */
const useOpenFirstPage = (
  live: LiveSnapshot | undefined,
  route: Route | undefined,
  atRoot: boolean,
) => {
  const replace = useReplace();
  const standIn = live === undefined ? undefined : standInPathOf(live, route);
  const first = live === undefined ? undefined : workspacesOf(live)[0]?.id;
  const projects = live?.projects.length;
  useEffect(() => {
    if (standIn !== undefined) {
      replace(`${standIn}${globalThis.location.search}`);
      return;
    }
    if (!atRoot || projects === undefined) return;
    if (needsOnboarding(projects, runInBrowser(readDismissed)))
      replace(SCREENS.onboarding.href);
    else if (first !== undefined)
      replace(
        pathOf({
          kind: opensNewSession() ? "new" : "workspace",
          workspaceId: first,
        }),
      );
  }, [atRoot, first, projects, replace, standIn]);
};

/**
 * Reads the signed-in Node and hands the shell its sources through
 * `onParts`. It wraps nothing: the shell's tree sits beside it, so the page
 * connecting after hydration and the Node's first answer re-render the
 * shell but never mount it again (a wrapper that appeared at that moment
 * re-created the whole frame, and a phone's open menu with it).
 */
const LiveSource = memo(function LiveSource({
  onParts,
}: {
  readonly onParts: (parts: LiveParts) => void;
}) {
  const replace = useReplace();
  const signIn = useSignInState();
  const segments = useShellSegments();
  const route = routeOfSegments(segments);
  const {
    failure,
    live: ready,
    status,
    ...sourceReads
  } = useLiveReads(signIn, route);
  const thread = useGoalThread(ready, goalIdOf(useShellPath()));
  const reading = useSettingsReads(route?.kind === "settings");
  const offer = usePickerOffer(signIn === "signed-in");
  const commands = useCommands();
  const { taskUpdates } = useHost();
  const submissions = useMemo(() => new WeakMap<object, string>(), []);
  const started = useStarted();
  const workspaceId = ready === undefined ? "" : workspaceIn(route, ready);
  const agents =
    ready === undefined ? undefined : agentEntriesOf(ready, workspaceId);
  const routines =
    ready === undefined ? undefined : routineEntriesOf(ready, workspaceId);
  const parts: LiveParts =
    ready === undefined
      ? { ...(failure === undefined ? {} : { failure }), status }
      : {
          ...(agents === undefined ? {} : { agents }),
          goals: goalSourceOf({
            canUpdate: taskUpdates !== false,
            command: commands.command,
            live: ready,
            refresh: sourceReads.refresh,
            submissions,
            ...(thread === undefined ? {} : { thread }),
            transcripts: sourceReads.transcripts,
          }),
          now: new Date(ready.readAt).toISOString(),
          ...(routines === undefined ? {} : { routines }),
          settings:
            reading === undefined
              ? undefined
              : settingsOf(reading, ready, {
                  counts: sectionCountsOf(agents, routines),
                  workspaceId,
                }),
          source: sourceWithFiles({
            ...sourceReads,
            ...commands,
            live: ready,
            ...(offer === undefined ? {} : { offer }),
            replace,
            started,
          }),
          status,
          usage: usageLevelsOf(ready),
        };
  // Each read builds new sources; `memo` keeps the shell's renders from rendering this again.
  useEffect(() => {
    onParts(parts);
  });
  // Pages outside the routes, such as onboarding, stay where they are.
  useOpenFirstPage(ready, route, segments.length === 0);
  return null;
});

const STARTING: LiveParts = { status: "starting" };

const ConnectedSettings = ({
  children,
  parts,
}: {
  readonly children: ReactNode;
  readonly parts: LiveParts;
}) => (
  <SettingsSourceProvider
    {...(parts.settings === undefined ? {} : { data: parts.settings })}
  >
    <LiveUsageScope
      {...(parts.usage === undefined ? {} : { levels: parts.usage })}
    >
      {children}
    </LiveUsageScope>
  </SettingsSourceProvider>
);

/**
 * The shell's data source: the page's one connection to the Node that
 * served it, and the Node's data while that Node signs the page in. The
 * server render, a signed-out page and a page before the Node's first
 * answer show no data at all. The shell's tree keeps its place before and
 * after the page connects.
 */
export const LiveShellProvider = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const [parts, setParts] = useState<LiveParts>(STARTING);
  const [link, setLink] = useState<LiveLink>();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [boot, setBoot] = useState<ShellBoot>();
  const [build, setBuild] = useState<ShellBuild>(NO_BUILD);
  const [nodes, setNodes] = useState<NodeSwitchView>();
  const [fleet, updateFleet] = useReducer(applyFleetUpdate, EMPTY_FLEET);
  const signedOut =
    parts.status === "starting" || parts.status === "signed-out";
  return (
    <FleetHealthProvider
      dismissDisk={(id, at) => {
        updateFleet({ at, id, kind: "dismiss-disk" });
      }}
      value={signedOut ? EMPTY_FLEET : fleet}
    >
      <HostProvider fallback={null}>
        <LiveSource onParts={setParts} />
        <LiveLinkState onLink={setLink} />
        <LiveUnconfirmedSignOut onUnconfirmed={setUnconfirmed} />
        <LiveBoot onBoot={setBoot} />
        <LiveChannel onChannel={setBuild} />
        <LiveNodes onNodes={setNodes} />
        <LiveFleetHealth onUpdate={updateFleet} />
        <LiveUpdateCard />
      </HostProvider>
      <ShellSourceProvider
        {...(boot === undefined ? {} : { boot })}
        {...build}
        {...(parts.source === undefined
          ? {}
          : { source: withLink(link, parts.source) })}
        {...(parts.failure === undefined ? {} : { failure: parts.failure })}
        status={parts.status}
        unconfirmedSignOut={unconfirmed}
      >
        <GoalSourceProvider
          {...(parts.goals === undefined ? {} : { source: parts.goals })}
        >
          <AgentListProvider
            {...(parts.agents === undefined ? {} : { base: parts.agents })}
            {...(parts.now === undefined ? {} : { now: parts.now })}
          >
            <RoutineBoardProvider
              {...(parts.routines === undefined
                ? {}
                : { base: parts.routines })}
            >
              <LiveChanges>
                <ConnectedSettings parts={parts}>
                  <NodeSwitchProvider
                    {...(nodes === undefined ? {} : { value: nodes })}
                  >
                    {children}
                  </NodeSwitchProvider>
                </ConnectedSettings>
              </LiveChanges>
            </RoutineBoardProvider>
          </AgentListProvider>
        </GoalSourceProvider>
      </ShellSourceProvider>
    </FleetHealthProvider>
  );
};

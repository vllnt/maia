"use client";

import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { Clock, Effect } from "effect";

import type { Connection, Fault, WriteFailure } from "../../connection";
import {
  type ConfirmLatch,
  countedOf,
  hasExpired,
  HostProvider,
  type LiveSource,
  makeConfirmLatch,
  shownAgain,
  useHost,
  useLiveSource,
  whenShown,
} from "../../host";
import type { ForkPoint, SwitchTarget } from "../../preview-shell";
import {
  type ChatTools,
  ChatToolsProvider,
  type ForkState,
  type PlacementRefusal,
} from "../../preview-shell/chat-tools";
import {
  type GoalDraft,
  SessionChipsProvider,
} from "../../preview-shell/conversation";
import { ShellSlot } from "../../slots";
import { makeReadingSessions } from "../review";
import { useSessionCommands } from "../session-commands";

import {
  forkedOf,
  type ForkPreview,
  forkViewOf,
  type SwitchPreview,
  switchViewOf,
} from "./map";
import {
  confirmFork,
  confirmSwitch,
  previewFork,
  previewSwitch,
  readChangedFiles,
  readPlacementRefusals,
} from "./programs";

type Files = ReadonlyMap<string, readonly string[]>;

/** The chips over a Session's composer that read the Node: its goal, opened on a `/goal` draft. */
/** The composer's chips of a Session: the features the `composer.chip` slot holds. */
const chipsOf = (sessionId: string, draft?: GoalDraft) => (
  <ShellSlot
    id="composer.chip"
    props={{ ...(draft === undefined ? {} : { draft }), sessionId }}
  />
);

/** How often a shown Session's changed files read again. */
const EVERY = "10 seconds";
const NO_FILES: Effect.Effect<Files> = Effect.succeed(new Map());

/** The changed files of the Sessions some chat shows, side by side, every ten seconds while any shows. */
const useFiles = () => {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const watchFiles = useCallback((sessionId: string) => {
    setCounts((current) => countedOf(current, [sessionId], 1));
    return () => {
      setCounts((current) => countedOf(current, [sessionId], -1));
    };
  }, []);
  const key = [...counts.keys()].toSorted().join("\n");
  const reading = useMemo(() => makeReadingSessions(), []);
  const source = useMemo((): LiveSource<Files, Fault> => {
    const ids = key === "" ? [] : key.split("\n");
    return ids.length === 0
      ? { onDefect: "offline", read: NO_FILES }
      : {
          every: EVERY,
          onDefect: "offline",
          read: readChangedFiles(ids, reading),
        };
  }, [key, reading]);
  const followed = useLiveSource(source);
  const files =
    followed.state.status === "ready" ? followed.state.value : NO_FILE_MAP;
  return { files, watchFiles };
};

const NO_FILE_MAP: Files = new Map();

type Refusals = ReadonlyMap<string, PlacementRefusal>;

/** How often a draft's placement reads again while it shows. */
const PLACEMENT_EVERY = "30 seconds";
const NO_REFUSALS: Refusals = new Map();

/**
 * Whether the Node has room for a new Session of each executor some draft
 * shows: read at once, every 30 seconds while the page shows, at once when
 * it shows again, and on Try again.
 */
const usePlacements = () => {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const watchPlacement = useCallback((executors: readonly string[]) => {
    setCounts((current) => countedOf(current, executors, 1));
    return () => {
      setCounts((current) => countedOf(current, executors, -1));
    };
  }, []);
  const key = [...counts.keys()].toSorted().join("\n");
  const source = useMemo((): LiveSource<Refusals, Fault> => {
    const executors = key === "" ? [] : key.split("\n");
    return executors.length === 0
      ? { onDefect: "offline", read: Effect.succeed(NO_REFUSALS) }
      : {
          every: PLACEMENT_EVERY,
          onDefect: "offline",
          read: Effect.andThen(whenShown, readPlacementRefusals(executors)),
          wake: shownAgain,
        };
  }, [key]);
  const followed = useLiveSource(source);
  const refusals =
    followed.state.status === "ready" ? followed.state.value : NO_REFUSALS;
  return { checkPlacementAgain: followed.refresh, refusals, watchPlacement };
};

/** What the person asked for: a fork of a Session, at `point` when it names one, or a switch when `target` names where to. */
type Request = {
  readonly point?: ForkPoint;
  readonly sessionId: string;
  readonly target?: SwitchTarget;
};

type Preview =
  | { readonly fork: ForkPreview }
  | { readonly switch: SwitchPreview; readonly target: SwitchTarget };

/**
 * A fork's or a switch's state, the preview a confirmation repeats, which
 * attempt it belongs to, what the person asked for (to ask again), and
 * whether the person closed the dialog while the Node works (the answer
 * still lands and opens it again).
 */
type Fork = {
  readonly attempt: number;
  readonly hidden?: true;
  readonly preview?: Preview;
  readonly request?: Request;
  readonly view: ForkState;
};

const IDLE: Fork = { attempt: 0, view: { status: "idle" } };

/** The fork as the dialog shows it: closed while the person put it away during a confirmation. */
const shownOf = ({ hidden, view }: Fork): ForkState =>
  hidden === true ? { status: "idle" } : view;

/**
 * Closes the dialog. Before a confirmation it drops the attempt, so a late
 * preview never shows. During one the fork goes on: the dialog hides,
 * and the Node's answer, forked or refused, opens it again to say which.
 */
const closed = (current: Fork): Fork =>
  current.view.status === "confirming"
    ? { ...current, hidden: true }
    : { attempt: current.attempt + 1, view: { status: "idle" } };

const targetOf = (target?: SwitchTarget) =>
  target === undefined ? {} : { target };

/** Asks the Node for the preview the request needs, as the dialog holds it. */
const previewOf = ({
  point,
  sessionId,
  target,
}: Request): Effect.Effect<Omit<Fork, "attempt">, WriteFailure, Connection> =>
  target === undefined
    ? Effect.map(previewFork(sessionId, point), (preview) => ({
        preview: { fork: preview },
        view: { preview: forkViewOf(preview), status: "ready" },
      }))
    : Effect.map(previewSwitch(sessionId, target), (preview) => ({
        preview: { switch: preview, target },
        view: { preview: switchViewOf(preview, target), status: "ready" },
      }));

/** Confirms the held preview under its own command id; the confirmation starts the new Session and hands it the conversation. */
const confirmOf = (
  preview: Preview,
): Effect.Effect<ForkState, WriteFailure, Connection> =>
  "fork" in preview
    ? confirmFork(preview.fork).pipe(Effect.map((result) => forkedOf(result)))
    : confirmSwitch(preview.switch).pipe(
        Effect.map((result) => forkedOf(result, preview.target)),
      );

/** Settles the Node's answer to one attempt while that attempt still stands. */
type Settle = (attempt: number, next: Omit<Fork, "attempt">) => void;

const settled =
  (settle: Settle, attempt: number, request?: Request) =>
  <A,>(
    work: Effect.Effect<A, WriteFailure, Connection>,
    next: (a: A) => Omit<Fork, "attempt">,
  ) =>
    Effect.matchEffect(work, {
      onFailure: ({ text }) =>
        Effect.sync(() => {
          settle(attempt, {
            ...(request === undefined ? {} : { request }),
            view: { status: "failed", text, ...targetOf(request?.target) },
          });
        }),
      onSuccess: (value) =>
        Effect.sync(() => {
          settle(attempt, next(value));
        }),
    });

/** The ways into the flow: a fork, a switch, or the same request again after its offer expired. */
const useStarts = (start: (request: Request) => void, request?: Request) => {
  const askAgain = useCallback(() => {
    if (request !== undefined) start(request);
  }, [request, start]);
  const startFork = useCallback(
    (sessionId: string, point?: ForkPoint) => {
      start({ sessionId, ...(point === undefined ? {} : { point }) });
    },
    [start],
  );
  const startSwitch = useCallback(
    (sessionId: string, target: SwitchTarget) => {
      start({ sessionId, target });
    },
    [start],
  );
  return { askAgain, startFork, startSwitch };
};

/**
 * Confirms a ready offer under its own command id, or, once its time ran
 * out, settles it as expired and sends nothing. None before an offer is
 * ready, and none for a second press on the same offer: `fork` is the
 * render's, so two presses in one tick both see it ready, and the latch,
 * which the next ask opens, lets one through.
 */
export const confirmFlow = ({
  fork,
  latch,
  setFork,
  settle,
}: {
  readonly fork: Fork;
  readonly latch: ConfirmLatch;
  readonly setFork: (fork: Fork) => void;
  readonly settle: Settle;
}) => {
  const { attempt, preview, request, view } = fork;
  if (preview === undefined || view.status !== "ready" || !latch.pass()) return;
  const kept = { preview, ...(request === undefined ? {} : { request }) };
  return Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      hasExpired(view.preview, now)
        ? Effect.sync(() => {
            settle(attempt, { ...kept, view: { ...view, status: "expired" } });
          })
        : Effect.andThen(
            Effect.sync(() => {
              setFork({
                attempt,
                ...kept,
                view: { ...view, status: "confirming" },
              });
            }),
            settled(
              settle,
              attempt,
              request,
            )(confirmOf(preview), (done) => ({
              view: done,
            })),
          ),
    ),
  );
};

/**
 * Asks for a fork or a switch under a new attempt: the dialog shows it
 * previewing, the Node's preview settles it, and the latch opens, so the
 * person can confirm the new offer even after confirming the one before.
 */
export const startFork = (
  {
    attempt,
    latch,
    runtime,
    setFork,
    settle,
  }: {
    readonly attempt: number;
    readonly latch: ConfirmLatch;
    readonly runtime: {
      readonly runFork: (
        program: Effect.Effect<void, never, Connection>,
      ) => unknown;
    };
    readonly setFork: (fork: Fork) => void;
    readonly settle: Settle;
  },
  request: Request,
): void => {
  const { sessionId, target } = request;
  latch.open();
  setFork({
    attempt,
    request,
    view: { sessionId, status: "previewing", ...targetOf(target) },
  });
  runtime.runFork(
    settled(
      settle,
      attempt,
      request,
    )(previewOf(request), (next) => ({
      ...next,
      request,
    })),
  );
};

/**
 * The fork and switch flow: preview, then the person's explicit
 * confirmation, then the receipt. The dialog shows each step at once; the
 * hook drops an answer that arrives after the person cancelled or started
 * again. A confirmation after the offer expired sends nothing and offers to
 * ask again. The latch lives for the screen (`useRef`) and the handlers
 * alone read it.
 */
const useFork = () => {
  const { runtime } = useHost();
  const [fork, setFork] = useState<Fork>(IDLE);
  const latch = useRef(makeConfirmLatch());
  const settle = useCallback<Settle>((attempt, next) => {
    setFork((current) =>
      current.attempt === attempt ? { attempt, ...next } : current,
    );
  }, []);
  const start = useCallback(
    (request: Request) => {
      startFork(
        {
          attempt: fork.attempt + 1,
          latch: latch.current,
          runtime,
          setFork,
          settle,
        },
        request,
      );
    },
    [fork.attempt, runtime, settle],
  );
  const confirm = useCallback(() => {
    const program = confirmFlow({
      fork,
      latch: latch.current,
      setFork,
      settle,
    });
    if (program !== undefined) runtime.runFork(program);
  }, [fork, runtime, settle]);
  const cancelFork = useCallback(() => {
    setFork(closed);
  }, []);
  return {
    cancelFork,
    confirmFork: confirm,
    fork: shownOf(fork),
    ...useStarts(start, fork.request),
  };
};

/** Builds the chat's tools in the page's runtime and hands them up; it renders nothing. */
const ToolsSource = memo(function ToolsSource({
  onTools,
}: {
  readonly onTools: (tools: ChatTools) => void;
}) {
  const { files, watchFiles } = useFiles();
  const commands = useSessionCommands();
  const { checkPlacementAgain, refusals, watchPlacement } = usePlacements();
  const flow = useFork();
  const { askAgain, cancelFork, confirmFork: confirm, fork } = flow;
  const { startFork, startSwitch } = flow;
  const tools = useMemo(
    (): ChatTools => ({
      askAgain,
      cancelFork,
      checkPlacementAgain,
      commands,
      confirmFork: confirm,
      files,
      fork,
      refusals,
      startFork,
      startSwitch,
      watchFiles,
      watchPlacement,
    }),
    [
      askAgain,
      cancelFork,
      checkPlacementAgain,
      commands,
      confirm,
      files,
      fork,
      refusals,
      startFork,
      startSwitch,
      watchFiles,
      watchPlacement,
    ],
  );
  useEffect(() => {
    onTools(tools);
  }, [onTools, tools]);
  return null;
});

/**
 * The chat's Node tools on the signed-in Node: a shown Session's changed
 * files (`session.diff`) for file links, its executor's commands
 * (`session.command.list`, then `.preview` and `.confirm`), and forking at a turn or the
 * newest one (`session.fork.preview`, then `session.fork.confirm` with its receipt).
 * The shell's tree sits beside the page's connection, as with the live
 * shell, so connecting after hydration never mounts the shell again.
 */
export const LiveChatTools = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const [tools, setTools] = useState<ChatTools>();
  return (
    <>
      <HostProvider fallback={null}>
        <ToolsSource onTools={setTools} />
      </HostProvider>
      <ChatToolsProvider {...(tools === undefined ? {} : { tools })}>
        <SessionChipsProvider chipsOf={chipsOf}>
          {children}
        </SessionChipsProvider>
      </ChatToolsProvider>
    </>
  );
};

"use client";

import { useCallback, useRef, useState } from "react";

import { Clock, Effect } from "effect";

import type { Connection, WriteFailure } from "../../connection";
import {
  type ConfirmLatch,
  hasExpired,
  makeConfirmLatch,
  useHost,
} from "../../host";
import type { ForkPoint, SwitchTarget } from "../../preview-shell";
import type { ForkState } from "../../preview-shell/chat-tools";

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
} from "./programs";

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

/** What a step of the flow reads and writes: the state, the latch, and how an answer settles. */
type Flow = {
  readonly fork: Fork;
  readonly latch: ConfirmLatch;
  readonly setFork: (fork: Fork) => void;
  readonly settle: Settle;
};

const settled =
  (settle: Settle, attempt: number, request?: Request) =>
  <TValue>(
    work: Effect.Effect<TValue, WriteFailure, Connection>,
    next: (value: TValue) => Omit<Fork, "attempt">,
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
export const confirmFlow = ({ fork, latch, setFork, settle }: Flow) => {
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

/** A new attempt: the flow without its state, plus the attempt's number and the runtime that runs it. */
type Starting = Omit<Flow, "fork"> & {
  readonly attempt: number;
  readonly runtime: {
    readonly runFork: (
      program: Effect.Effect<void, never, Connection>,
    ) => unknown;
  };
};

/**
 * Asks for a fork or a switch under a new attempt: the dialog shows it
 * previewing, the Node's preview settles it, and the latch opens, so the
 * person can confirm the new offer even after confirming the one before.
 */
export const startFork = (
  { attempt, latch, runtime, setFork, settle }: Starting,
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
 * The two handlers that send: asking under the next attempt, and
 * confirming a ready offer. The latch lives for the screen (`useRef`) and
 * these handlers alone read it.
 */
const useHandlers = ({ fork, setFork, settle }: Omit<Flow, "latch">) => {
  const { runtime } = useHost();
  const latch = useRef(makeConfirmLatch());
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
    [fork.attempt, runtime, setFork, settle],
  );
  const confirm = useCallback(() => {
    const program = confirmFlow({
      fork,
      latch: latch.current,
      setFork,
      settle,
    });
    if (program !== undefined) runtime.runFork(program);
  }, [fork, runtime, setFork, settle]);
  return { confirm, start };
};

/**
 * The fork and switch flow: preview, then the person's explicit
 * confirmation, then the receipt. The dialog shows each step at once; the
 * hook drops an answer that arrives after the person cancelled or started
 * again. A confirmation after the offer expired sends nothing and offers to
 * ask again.
 */
export const useFork = () => {
  const [fork, setFork] = useState<Fork>(IDLE);
  const settle = useCallback<Settle>((attempt, next) => {
    setFork((current) =>
      current.attempt === attempt ? { attempt, ...next } : current,
    );
  }, []);
  const { confirm, start } = useHandlers({ fork, setFork, settle });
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

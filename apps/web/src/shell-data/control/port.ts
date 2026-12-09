import { Effect } from "effect";

import type { Connection, WriteFailure } from "../../connection";
import type {
  ControlPort,
  PausePreview,
  Route,
  SessionControl,
} from "../../preview-shell";
import type { WriteOutcome } from "../../preview-shell/conversation";

import {
  confirmPause,
  previewPause,
  readControl,
  recoveryStopped,
  resumeControl,
  retryControl,
} from "./programs";

/** Runs a program that never fails in the page's runtime and hands its value on; the function it returns stops the program. */
export type Fork = <TValue>(
  program: Effect.Effect<TValue, never, Connection>,
  onDone: (value: TValue) => void,
) => () => void;

/** The Session a route shows, as the page's last read holds it; none for a route with no Session yet. */
export type SessionOf = (route: Route) =>
  | undefined
  | {
      /** The open goal's state as the Session list carries it. */
      readonly goal?: SessionControl["goal"];
      readonly id: string;
      readonly recovery?: unknown;
      readonly revision: string;
      readonly state: string;
    };

/** Stopped for Pause and Resume: stopped, or recovering after the Node stopped retrying it. */
const stoppedOf = (session: NonNullable<ReturnType<SessionOf>>): boolean =>
  session.state === "stopped" || recoveryStopped(session);

type Parts = {
  readonly fork: Fork;
  /** Reads the Node again after a write it did. */
  readonly refresh: () => void;
  readonly sessionOf: SessionOf;
};

export const NO_SESSION = {
  status: "failed",
  text: "This conversation has no Session yet.",
} as const satisfies WriteOutcome;

/** A write's end as an outcome: done, or the Node's words. */
const outcomeOf = (
  program: Effect.Effect<unknown, WriteFailure, Connection>,
): Effect.Effect<WriteOutcome, never, Connection> =>
  program.pipe(
    Effect.match({
      onFailure: ({ text }): WriteOutcome => ({ status: "failed", text }),
      onSuccess: (): WriteOutcome => ({ status: "done" }),
    }),
  );

/** Runs a write, hands its outcome on, and reads the Node again when it did something. */
const write = (
  { fork, refresh }: Parts,
  program: Effect.Effect<unknown, WriteFailure, Connection>,
  onOutcome: (outcome: WriteOutcome) => void,
) => {
  fork(outcomeOf(program), (outcome) => {
    onOutcome(outcome);
    if (outcome.status === "done") refresh();
  });
};

/** The preview of a pause, and its one confirmation, which repeats what the preview sealed. */
const pauseOf =
  (parts: Parts): ControlPort["pause"] =>
  (route, onPreview) => {
    const session = parts.sessionOf(route);
    if (session === undefined) {
      onPreview(NO_SESSION);
      return;
    }
    parts.fork(
      previewPause(session.id).pipe(
        Effect.match({
          onFailure: ({ text }): PausePreview => ({ status: "failed", text }),
          onSuccess: (sealed): PausePreview => ({
            confirm: (onOutcome) => {
              write(parts, confirmPause(sealed), onOutcome);
            },
            status: "ready",
            turns: sealed.turns.length,
          }),
        }),
      ),
      onPreview,
    );
  };

const readOf =
  (parts: Parts): ControlPort["read"] =>
  (route, onRead) => {
    const session = parts.sessionOf(route);
    if (session === undefined) onRead();
    else
      parts.fork(
        readControl(session.id, stoppedOf(session)).pipe(
          Effect.map((control) =>
            session.state === "stopping"
              ? { ...control, stopping: true as const }
              : control,
          ),
        ),
        onRead,
      );
  };

const resumeOf =
  (parts: Parts): ControlPort["resume"] =>
  (route, onOutcome) => {
    const session = parts.sessionOf(route);
    if (session === undefined) {
      onOutcome(NO_SESSION);
      return;
    }
    parts.fork(resumeControl(session.id).pipe(Effect.result), (result) => {
      if (result._tag === "Failure") {
        onOutcome({ status: "failed", text: result.failure.text });
        return;
      }
      onOutcome({ revision: result.success, status: "done" });
      parts.refresh();
    });
  };

/**
 * Pause, Resume and Retry of the Session each route shows. The page uses the
 * same Session snapshot for Resume and for sending a message.
 */
export const controlPortOf = (parts: Parts): ControlPort => ({
  pause: pauseOf(parts),
  read: readOf(parts),
  resume: resumeOf(parts),
  retry: (route, onOutcome) => {
    const session = parts.sessionOf(route);
    if (session === undefined) onOutcome(NO_SESSION);
    else write(parts, retryControl(session.id), onOutcome);
  },
  snapshotOf: (route) => {
    const session = parts.sessionOf(route);
    if (session === undefined) return;
    return {
      ...(session.goal === undefined ? {} : { goal: session.goal }),
      revision: session.revision,
      sessionId: session.id,
      starting:
        session.state === "starting" ||
        (session.state === "recovering" && !recoveryStopped(session)),
    };
  },
});

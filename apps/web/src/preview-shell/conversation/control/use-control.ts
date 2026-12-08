"use client";

import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import type {
  ControlSnapshot,
  PausePreview,
  ResumeOutcome,
  SessionControl,
  WriteOutcome,
} from "../../frame";

import type { ControlBarProps } from "./bar";
import { type ControlHeld, controlViewOf, IDLE, phaseAt } from "./control";

/** A Session's Pause and Resume, bound to the conversation's route. */
export type ConversationControl = {
  readonly pause: (onPreview: (preview: PausePreview) => void) => void;
  readonly read: (onRead: (control?: SessionControl) => void) => void;
  readonly resume: (onOutcome: (outcome: ResumeOutcome) => void) => void;
  readonly snapshot?: ControlSnapshot;
};

type SetHeld = Dispatch<SetStateAction<ControlHeld>>;

/** A request on its way: the buttons wait, and an earlier refusal goes. */
const busy = (current: ControlHeld): ControlHeld => ({
  ...current,
  phase: { kind: "busy" },
  problem: undefined,
});

/** How a pause or a resume went: the Node's words when it refused; one more read when it did it. */
const settle =
  (setHeld: SetHeld, readAgain: () => void) => (outcome: WriteOutcome) => {
    setHeld((current) => ({
      ...current,
      phase: { kind: "idle" },
      problem: outcome.status === "failed" ? outcome.text : undefined,
    }));
    if (outcome.status === "done") readAgain();
  };

/** Asks the Node for a pause's preview: the confirm shows it, or the bar shows why the Node refused. */
const pauseWith = (port: ConversationControl, setHeld: SetHeld) => () => {
  setHeld(busy);
  port.pause((preview) => {
    setHeld((current) =>
      preview.status === "ready"
        ? { ...current, phase: { kind: "confirm", preview } }
        : { ...current, phase: { kind: "idle" }, problem: preview.text },
    );
  });
};

type Held = {
  readonly held: ControlHeld;
  readonly readAgain: () => void;
  readonly setHeld: SetHeld;
};

/** What the bar's buttons do. */
const handlersOf = (
  port: ConversationControl,
  { held, readAgain, setHeld }: Held,
) => {
  const done = settle(setHeld, readAgain);
  return {
    onCancel: () => {
      setHeld((current) => ({ ...current, phase: { kind: "idle" } }));
    },
    onConfirm: () => {
      if (held.phase.kind !== "confirm") return;
      const { preview } = held.phase;
      setHeld(busy);
      preview.confirm(done);
    },
    onPause: pauseWith(port, setHeld),
  };
};

const showControl = (setHeld: SetHeld, control?: SessionControl) => {
  setHeld((current) =>
    control === undefined
      ? { phase: current.phase, problem: current.problem }
      : { ...current, control },
  );
};

/**
 * Reads the bar again when the Session, its revision or its listed goal
 * moves, and drops a late read from before that move. A goal set from the
 * CLI or another window moves no Session revision, so the goal is a key too.
 */
const useReadControl = (
  port: ConversationControl | undefined,
  reads: number,
  setHeld: SetHeld,
) => {
  const read = useEffectEvent((isCurrent: () => boolean) => {
    port?.read((control) => {
      if (isCurrent()) showControl(setHeld, control);
    });
  });
  const revision = port?.snapshot?.revision;
  const sessionId = port?.snapshot?.sessionId;
  const goal = port?.snapshot?.goal;
  useEffect(() => {
    let current = true;
    read(() => current);
    return () => {
      current = false;
    };
  }, [reads, revision, sessionId, goal]);
};

const useResume = (
  port: ConversationControl | undefined,
  { readAgain, setHeld }: Omit<Held, "held">,
  alreadyBusy: boolean,
) => {
  const pending = useRef<ControlSnapshot>(undefined);
  return () => {
    const snapshot = port?.snapshot;
    if (
      port === undefined ||
      snapshot === undefined ||
      alreadyBusy ||
      pending.current?.sessionId === snapshot.sessionId
    )
      return;
    pending.current = snapshot;
    const { sessionId } = snapshot;
    setHeld((current) => ({
      ...busy(current),
      phase: { kind: "resuming", sessionId },
    }));
    port.resume((outcome) => {
      if (pending.current !== snapshot) return;
      pending.current = undefined;
      setHeld((current) => resumed(current, sessionId, outcome));
      if (outcome.status === "done") readAgain();
    });
  };
};

const resumed = (
  current: ControlHeld,
  sessionId: string,
  outcome: ResumeOutcome,
): ControlHeld => {
  if (
    current.phase.kind !== "resuming" ||
    current.phase.sessionId !== sessionId
  )
    return current;
  return outcome.status === "done"
    ? { ...current, phase: { ...current.phase, revision: outcome.revision } }
    : { ...current, phase: IDLE.phase, problem: outcome.text };
};

/**
 * The bar over a Session's composer: it reads where the Session stands each
 * time the Session moves and after each pause or resume it did, pauses it
 * through one confirm in the page, and resumes it. Absent without a port,
 * or with nothing to show.
 */
export const useControl = (
  port: ConversationControl | undefined,
  running: boolean,
): ControlBarProps | undefined => {
  const [held, setHeld] = useState<ControlHeld>(IDLE);
  const [reads, setReads] = useState(0);
  useReadControl(port, reads, setHeld);
  const phase = phaseAt(held.phase, port?.snapshot);
  if (phase !== held.phase) setHeld({ ...held, phase });
  const view = controlViewOf({ ...held, phase }, running);
  const readAgain = () => {
    setReads((count) => count + 1);
  };
  const onResume = useResume(port, { readAgain, setHeld }, view?.busy === true);
  if (port === undefined || view === undefined) return undefined;
  return {
    ...view,
    ...handlersOf(port, { held, readAgain, setHeld }),
    onResume,
  };
};

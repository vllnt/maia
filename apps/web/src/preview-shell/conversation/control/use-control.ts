"use client";

import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useEffectEvent,
  useState,
} from "react";

import type { PausePreview, SessionControl, WriteOutcome } from "../../frame";

import type { ControlBarProps } from "./bar";
import { type ControlHeld, controlViewOf, IDLE } from "./control";

/** A Session's Pause and Resume, bound to the conversation's route. */
export type ConversationControl = {
  readonly pause: (onPreview: (preview: PausePreview) => void) => void;
  readonly read: (onRead: (control?: SessionControl) => void) => void;
  readonly resume: (onOutcome: (outcome: WriteOutcome) => void) => void;
  /** Changes each time the Session moves on the Node: the bar reads it again. */
  readonly stamp?: string;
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
    onResume: () => {
      setHeld(busy);
      port.resume(done);
    },
  };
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
  const read = useEffectEvent(() => {
    port?.read((control) => {
      setHeld((current) =>
        control === undefined
          ? { phase: current.phase, problem: current.problem }
          : { ...current, control },
      );
    });
  });
  const stamp = port?.stamp;
  useEffect(() => {
    read();
  }, [reads, stamp]);
  const view = controlViewOf(held, running);
  if (port === undefined || view === undefined) return undefined;
  const readAgain = () => {
    setReads((count) => count + 1);
  };
  return { ...view, ...handlersOf(port, { held, readAgain, setHeld }) };
};

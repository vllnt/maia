import {
  createContext,
  type RefObject,
  useContext,
  useMemo,
  useRef,
} from "react";

import { type Dictation, makeDictation } from "@maiaos/client-core/dictation";

import { createPlatformDictationEngine } from "../../../platform";
import { runEffectSync } from "../../../platform/runtime";

/** What the mounted dock lends the keyboard commands. */
export type DockDictation = {
  /** Cancels a running session; returns whether one was running. */
  readonly cancel: () => boolean;
  readonly dictating: () => boolean;
  /** Starts dictation, or stops listening and transcribes. */
  readonly toggle: () => void;
};

type DockRef = RefObject<DockDictation | undefined>;

export type DictationShared = {
  readonly controller: Dictation;
  /** The one mounted command dock: the Session composer or the task dock. */
  readonly dock: DockRef;
  /** Lends `dock` to the keyboard; the returned function takes it back. */
  readonly register: (dock: DockDictation) => () => void;
};

export const DictationContext = createContext<DictationShared | undefined>(
  undefined,
);

/**
 * One recognizer session and language choice for the whole cockpit, so
 * the shortcut and both docks share them. It holds no cockpit state, so
 * level updates re-render the dock alone.
 */
export const useDictationShared = (): DictationShared => {
  const controller = useMemo(
    () => runEffectSync(makeDictation(createPlatformDictationEngine())),
    [],
  );
  const dock = useRef<DockDictation>(undefined);
  return useMemo(
    () => ({
      controller,
      dock,
      register: (lent: DockDictation) => {
        dock.current = lent;
        return () => {
          if (dock.current === lent) dock.current = undefined;
        };
      },
    }),
    [controller],
  );
};

const NO_DOCK: DockRef = { current: undefined };

/** The mounted dock for the keyboard, or none outside a dictation scope. */
export const useDictationDockRef = (): DockRef =>
  useContext(DictationContext)?.dock ?? NO_DOCK;

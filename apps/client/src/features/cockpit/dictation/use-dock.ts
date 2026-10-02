import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  type Dictation,
  dictationField,
  type DictationOrigin,
  type DictationResult,
  type DictationState,
  dictationStatus,
  placeResult,
  type TextSelection,
} from "@maiaos/client-core/dictation";
import { Effect, Exit, Option, Stream } from "effect";

import { launchEffect, runEffectSync } from "../../../platform/runtime";
import type { InputFieldHandle } from "../../../ui/atoms";

import {
  DictationContext,
  type DictationShared,
  type DockDictation,
} from "./context";
import { dockField } from "./presentation";

type DockInput = {
  readonly maxLength?: number;
  readonly onText: (text: string) => void;
  readonly text: string;
};

type Box<TValue> = { current: TValue };

/** The running session's stop, held outside React state. */
type Running = { stop?: () => void };

const IDLE: DictationState = { locale: "auto", phase: { kind: "idle" } };

const dictating = (state: DictationState): boolean =>
  state.phase.kind === "listening" || state.phase.kind === "transcribing";

/** Mirrors the shared session into this dock. */
const useMirror = (controller?: Dictation): DictationState => {
  const [state, setState] = useState(() =>
    controller === undefined ? IDLE : runEffectSync(controller.current),
  );
  useEffect(
    () =>
      controller === undefined
        ? undefined
        : launchEffect(
            Stream.runForEach(controller.changes, (next) =>
              Effect.sync(() => {
                setState(next);
              }),
            ),
          ),
    [controller],
  );
  return state;
};

/** A caret seen in one text; another text puts the caret at its end. */
type Caret = { readonly at: TextSelection; readonly text: string };

/**
 * Where the transcript goes: the last caret the field reported for the
 * current text, else the end of the text, as when it changed without a
 * selection event.
 */
const caretIn = (caret: Caret, text: string): TextSelection =>
  caret.text === text ? caret.at : { end: text.length, start: text.length };

/** Where the caret is, so the transcript lands there, and where it goes after. */
const useSelection = (latest: Box<DockInput>, running: Running) => {
  const selection = useRef<Caret>({ at: { end: 0, start: 0 }, text: "" });
  const [placed, setPlaced] = useState<TextSelection>();
  const onSelectionChange = useCallback(
    (event: {
      readonly nativeEvent: { readonly selection: TextSelection };
    }) => {
      // While dictating, the field shows text the draft does not hold yet.
      if (running.stop !== undefined) return;
      selection.current = {
        at: event.nativeEvent.selection,
        text: latest.current.text,
      };
      setPlaced(undefined);
    },
    [latest, running],
  );
  const place = useCallback((text: string, caret: number) => {
    selection.current = { at: { end: caret, start: caret }, text };
    setPlaced({ end: caret, start: caret });
  }, []);
  return { onSelectionChange, place, placed, selection };
};

type Session = {
  readonly controller: Dictation;
  readonly inputRef: Box<InputFieldHandle | null>;
  readonly latest: Box<DockInput>;
  readonly onCommit: (origin: DictationOrigin, result: DictationResult) => void;
  readonly running: Running;
  readonly selection: Box<Caret>;
};

/** Starts a session from the draft and caret, or stops listening. */
const toggleSession = (session: Session) => {
  const { controller, inputRef, latest, onCommit, running, selection } =
    session;
  const { phase } = runEffectSync(controller.current);
  if (phase.kind === "listening") {
    launchEffect(controller.finish);
    return;
  }
  if (phase.kind === "transcribing") return;
  const { maxLength, text } = latest.current;
  const origin: DictationOrigin = {
    draft: text,
    selection: caretIn(selection.current, text),
    ...(maxLength === undefined ? {} : { maxLength }),
  };
  inputRef.current?.focus();
  running.stop = launchEffect(controller.dictate(origin), {
    onExit: (exit) => {
      running.stop = undefined;
      if (Exit.isSuccess(exit) && Option.isSome(exit.value))
        onCommit(origin, exit.value.value);
      inputRef.current?.focus();
    },
  });
};

/** What the dock lends the keyboard commands. */
const lend = (session: Session): DockDictation => {
  const { controller } = session;
  const active = () => dictating(runEffectSync(controller.current));
  return {
    cancel: () => {
      const running = active();
      if (running) launchEffect(controller.cancel);
      return running;
    },
    dictating: active,
    toggle: () => {
      toggleSession(session);
    },
  };
};

/** Lends this dock to the keyboard; unmounting cancels its session. */
const useLentDock = (
  shared: DictationShared | undefined,
  session: Omit<Session, "controller">,
) => {
  const { inputRef, latest, onCommit, running, selection } = session;
  useEffect(() => {
    if (shared === undefined) return;
    const takeBack = shared.register(
      lend({
        controller: shared.controller,
        inputRef,
        latest,
        onCommit,
        running,
        selection,
      }),
    );
    return () => {
      takeBack();
      running.stop?.();
    };
  }, [inputRef, latest, onCommit, running, selection, shared]);
};

/** The field, the latest dock input and the running session, kept across renders. */
const useDockReferences = (input: DockInput) => {
  const inputRef = useRef<InputFieldHandle>(null);
  const latest = useRef(input);
  const running = useMemo<Running>(() => ({}), []);
  useEffect(() => {
    latest.current = input;
  });
  return { inputRef, latest, running };
};

/**
 * Dictation for one command dock: the field shows the live transcript in
 * place and takes no typing while listening; the final text lands at the
 * caret through `onText`, the path typing takes; cancelling restores the
 * draft.
 */
export const useDictationDock = (input: DockInput) => {
  const shared = useContext(DictationContext);
  const state = useMirror(shared?.controller);
  const { inputRef, latest, running } = useDockReferences(input);
  const { onSelectionChange, place, placed, selection } = useSelection(
    latest,
    running,
  );
  const onCommit = useCallback(
    (origin: DictationOrigin, result: DictationResult) => {
      const commit = placeResult(origin, result, latest.current.text);
      latest.current.onText(commit.text);
      place(commit.text, commit.caret);
      inputRef.current?.focus();
    },
    [inputRef, latest, place],
  );
  useLentDock(shared, { inputRef, latest, onCommit, running, selection });
  return {
    dictating: dictating(state),
    field: {
      inputRef,
      onSelectionChange,
      ...dockField(state, dictationField(state.phase, input.text), placed),
    },
    shared,
    state,
    status: dictationStatus(state),
  };
};

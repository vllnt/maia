import {
  commandDefinition,
  type CommandId,
} from "@maiaos/client-core/commands";
import type { RefObject } from "react";

import type { InputFieldHandle } from "../../ui/atoms";

import type { DockDictation } from "./dictation";
import type { KeyPress } from "./keyboard-port";
import type { SessionDetailControls } from "./session";
import type { CockpitUiAction, CockpitView } from "./ui.model";

export type CommandTargets = {
  readonly controls: RefObject<SessionDetailControls | undefined>;
  /** The mounted command dock's dictation, for its keys. */
  readonly dictation: RefObject<DockDictation | undefined>;
  readonly dispatch: (action: CockpitUiAction) => void;
  readonly filterRef: RefObject<InputFieldHandle | null>;
  readonly focused?: string;
  readonly ids: readonly string[];
  /** The shell owns the layout; the cockpit asks it to maximize. */
  readonly onToggleMaximized?: () => void;
  readonly selectedId?: string;
  readonly view: CockpitView;
};

/**
 * Whether a command can do anything now. The launcher hides the rest and
 * a key for them keeps its browser default.
 */
export const commandAvailable = (
  targets: Omit<CommandTargets, "dictation" | "dispatch" | "filterRef">,
  command: CommandId,
): boolean => {
  const { focused, ids, onToggleMaximized, selectedId, view } = targets;
  const rules: Partial<Record<CommandId, boolean>> = {
    ["attention.next"]: focused === undefined && ids.length > 0,
    ["attention.open"]: focused === undefined && selectedId !== undefined,
    ["attention.previous"]: focused === undefined && ids.length > 0,
    // Dictation runs from its keys and the microphone, never the launcher.
    ["composer.cancelDictation"]: false,
    ["composer.dictate"]: false,
    ["composer.send"]: focused !== undefined,
    ["detail.close"]: focused !== undefined || view !== "overview",
    ["launcher.open"]: false,
    ["overlay.close"]: false,
    ["session.archive"]: focused !== undefined || selectedId !== undefined,
    ["session.stop"]: focused !== undefined || selectedId !== undefined,
    ["turn.interrupt"]: focused !== undefined,
    ["turn.wait"]: focused !== undefined,
    ["work.toggleMaximized"]: onToggleMaximized !== undefined,
  };
  return rules[command] ?? commandDefinition(command).unavailable === undefined;
};

/** Composer commands act on the focused Session; send needs the composer focused. */
const composerCommand = (
  targets: CommandTargets,
  command: CommandId,
  press?: KeyPress,
): boolean => {
  const controls = targets.controls.current;
  if (controls === undefined) return false;
  if (command === "composer.send") {
    if (press !== undefined && press.surface !== "composer") return false;
    // While dictating, the field shows text the draft does not hold yet.
    if (targets.dictation.current?.dictating() !== true) controls.send();
  }
  if (command === "turn.wait") controls.wait();
  if (command === "turn.interrupt") controls.prepareInterrupt();
  return true;
};

const COMPOSER = new Set<CommandId>([
  "composer.send",
  "turn.interrupt",
  "turn.wait",
]);

/**
 * Dictation keys act on the mounted dock from inside its field; Escape
 * cancels a running session and otherwise keeps its meaning.
 */
const dictationCommand = (
  targets: CommandTargets,
  command: CommandId,
  press?: KeyPress,
): boolean => {
  const dock = targets.dictation.current;
  if (dock === undefined || press?.surface !== "composer") return false;
  if (command === "composer.cancelDictation") return dock.cancel();
  dock.toggle();
  return true;
};

const DICTATION = new Set<CommandId>([
  "composer.cancelDictation",
  "composer.dictate",
]);

/**
 * Runs one command and says whether it used the key; a command that can do
 * nothing now leaves the key alone.
 */
export const runCommand = (
  targets: CommandTargets,
  command: CommandId,
  press?: KeyPress,
): boolean => {
  const { dispatch, filterRef, ids, onToggleMaximized, view } = targets;
  if (DICTATION.has(command)) return dictationCommand(targets, command, press);
  const always = command === "launcher.open" || command === "overlay.close";
  if (!always && !commandAvailable(targets, command)) {
    const { unavailable } = commandDefinition(command);
    if (unavailable !== undefined)
      dispatch({ notice: unavailable, type: "notice" });
    return unavailable !== undefined;
  }
  if (COMPOSER.has(command)) return composerCommand(targets, command, press);
  if (command === "work.toggleMaximized") {
    onToggleMaximized?.();
    return true;
  }
  if (command === "list.filter") {
    // The overview and the all-Sessions list own a filter field; the
    // others switch to the all-Sessions list first.
    if (view !== "overview" && view !== "portfolio")
      dispatch({ type: "view", view: "portfolio" });
    filterRef.current?.focus();
    return true;
  }
  dispatch({ command, ids, type: "command" });
  return true;
};

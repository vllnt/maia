import {
  commandDefinition,
  type CommandId,
} from "@maiaos/client-core/commands";
import type { RefObject } from "react";

import type { InputFieldHandle } from "../../ui/atoms";

import type { SessionDetailControls } from "./session";
import type { CockpitUiAction } from "./ui.model";

export type CommandTargets = {
  readonly controls: RefObject<SessionDetailControls | undefined>;
  readonly dispatch: (action: CockpitUiAction) => void;
  readonly filterRef: RefObject<InputFieldHandle | null>;
  readonly focused?: string;
  readonly ids: readonly string[];
  /** The shell owns the layout; the cockpit asks it to maximize. */
  readonly onToggleMaximized?: () => void;
};

const COMPOSER = new Set<CommandId>([
  "composer.send",
  "turn.interrupt",
  "turn.wait",
]);

/** Composer commands act on the focused Session and need one. */
const composerCommand = (
  targets: CommandTargets,
  command: CommandId,
): boolean => {
  const controls = targets.controls.current;
  const { dispatch, focused } = targets;
  if (focused === undefined || controls === undefined) return false;
  if (command === "composer.send") controls.send();
  if (command === "turn.wait") controls.wait();
  if (command === "turn.interrupt")
    dispatch({
      overlay: { kind: "interrupt", sessionId: focused },
      type: "overlay",
    });
  return true;
};

/**
 * Runs one command and says whether it used the key: composer commands
 * reach the focused Session, `/` focuses the filter, the rest is
 * presentation state.
 */
export const runCommand = (
  targets: CommandTargets,
  command: CommandId,
): boolean => {
  const { dispatch, filterRef, focused, ids, onToggleMaximized } = targets;
  if (COMPOSER.has(command)) return composerCommand(targets, command);
  if (command === "detail.close" && focused === undefined) return false;
  if (command === "work.toggleMaximized") {
    onToggleMaximized?.();
    return onToggleMaximized !== undefined;
  }
  if (command === "list.filter") {
    dispatch({ type: "view", view: "portfolio" });
    filterRef.current?.focus();
    return true;
  }
  const { unavailable } = commandDefinition(command);
  dispatch({
    command,
    ids,
    type: "command",
    ...(unavailable === undefined ? {} : { unavailable }),
  });
  return true;
};

import { useEffect, useMemo, useRef } from "react";

import {
  chordFromKey,
  type CommandContext,
  type CommandId,
  compileKeymap,
  defaultKeymap,
  type KeyChord,
} from "@maiaos/client-core/commands";
import { Option } from "effect";

import type { KeyboardPort, KeyPress } from "./keyboard-port";

const ACTIVATION = new Set(["enter", "space"]);
const ARROWS = new Set(["arrowdown", "arrowleft", "arrowright", "arrowup"]);

/** Keys another owner keeps: terminals, focused controls, arrow owners. */
const ownedElsewhere = (press: KeyPress, chord: KeyChord): boolean =>
  press.inTerminal ||
  press.extraModifier ||
  (press.onControl && !chord.mod && ACTIVATION.has(chord.key)) ||
  (press.ownsArrows && ARROWS.has(chord.key));

/**
 * Routes hardware keys through the one command registry. `context` says
 * which surface owns the keyboard; `run` returns whether it used the
 * command, so an unused key keeps its browser default.
 */
export const useKeyboardCommands = (
  keyboard: KeyboardPort,
  context: (press: KeyPress) => Exclude<CommandContext, "global">,
  run: (command: CommandId, press: KeyPress) => boolean,
) => {
  const keymap = useMemo(() => compileKeymap(defaultKeymap()), []);
  const latest = useRef({ context, run });
  useEffect(() => {
    latest.current = { context, run };
  }, [context, run]);
  useEffect(
    () =>
      keyboard.subscribe((press) => {
        const chord = chordFromKey(press);
        if (ownedElsewhere(press, chord)) return false;
        const command = keymap.resolve(chord, latest.current.context(press));
        return (
          Option.isSome(command) && latest.current.run(command.value, press)
        );
      }),
    [keyboard, keymap],
  );
  return keymap;
};

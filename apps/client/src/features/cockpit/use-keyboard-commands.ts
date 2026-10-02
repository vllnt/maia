import { useEffect, useMemo, useRef } from "react";

import {
  chordFromKey,
  type CommandContext,
  type CommandId,
  compileKeymap,
  defaultKeymap,
} from "@maiaos/client-core/commands";
import { Option } from "effect";

import type { KeyboardPort, KeyPress } from "./keyboard-port";

/**
 * Routes hardware keys through the one command registry. `context` says
 * which surface owns the keyboard; `run` returns whether it used the
 * command, so an unused key keeps its browser default.
 */
export const useKeyboardCommands = (
  keyboard: KeyboardPort,
  context: (press: KeyPress) => Exclude<CommandContext, "global">,
  run: (command: CommandId) => boolean,
) => {
  const keymap = useMemo(() => compileKeymap(defaultKeymap()), []);
  const latest = useRef({ context, run });
  useEffect(() => {
    latest.current = { context, run };
  }, [context, run]);
  useEffect(
    () =>
      keyboard.subscribe((press) => {
        const command = keymap.resolve(
          chordFromKey(press),
          latest.current.context(press),
        );
        return Option.isSome(command) && latest.current.run(command.value);
      }),
    [keyboard, keymap],
  );
  return keymap;
};

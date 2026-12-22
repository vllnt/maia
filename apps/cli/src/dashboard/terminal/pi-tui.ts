import type * as PiTui from "@earendil-works/pi-tui";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";

import { type LoadSurface, type Surface, TerminalFailure } from "./terminal.js";

type Library = Pick<
  typeof PiTui,
  | "isKeyRelease"
  | "isKeyRepeat"
  | "matchesKey"
  | "ProcessTerminal"
  | "TuiAltScreen"
>;

/** pi-tui writes no debug log unless a directory names one. */
const NO_LOG_DIRECTORY = undefined;

/** A full-screen pi-tui on this process's terminal; it leaves the screen it replaced untouched. */
const surfaceOf = (library: Library): Surface => {
  const terminal = new library.ProcessTerminal();
  const tui = new library.TuiAltScreen(terminal, false, NO_LOG_DIRECTORY, {
    mouse: false,
  });
  return {
    drain: () => terminal.drainInput(),
    matches: (input, key) =>
      library.matchesKey(input, key) &&
      !library.isKeyRelease(input) &&
      !library.isKeyRepeat(input),
    show: (paint, onInput) => {
      tui.addChild({ invalidate: constVoid, render: paint });
      tui.addInputListener((input) => {
        onInput(input);
        return { consume: true };
      });
    },
    size: () => ({ columns: terminal.columns, rows: terminal.rows }),
    start: () => {
      tui.start();
    },
    stop: () => {
      tui.stop({ preserveScreen: true });
    },
  };
};

/**
 * The first terminal use loads pi-tui, since evaluating it would cost every
 * other command. A package that is missing is an installation fault.
 */
export const loadPiTui = (
  importLibrary: () => Promise<Library> = () =>
    import("@earendil-works/pi-tui"),
): LoadSurface =>
  Effect.tryPromise({
    catch: (cause) => new TerminalFailure({ cause, reason: "missing" }),
    try: importLibrary,
  }).pipe(Effect.map(surfaceOf));

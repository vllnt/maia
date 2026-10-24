/**
 * Terminal modes the dashboard may leave on, each as the sequence that turns it
 * on and the one that turns it off, in the order pi-tui turns them on. The
 * ledger follows the output written to the terminal, so a mode resets when
 * something enabled it and nothing has reset it since.
 */
const MODES: readonly (readonly [on: string, off: string])[] = [
  ["\u001B[?1049h", "\u001B[?1049l"],
  ["\u001B[?7l", "\u001B[?7h"],
  ["\u001B[?25l", "\u001B[?25h"],
  ["\u001B[?2004h", "\u001B[?2004l"],
  ["\u001B[>7u", "\u001B[<u"],
  ["\u001B[>4;2m", "\u001B[>4;0m"],
];

/** The reset sequences of the modes now on, in table order. */
export type ModeLedger = readonly string[];

export const NO_MODES: ModeLedger = [];

/** The ledger after a chunk of terminal output: the last sequence of each mode wins. */
export const observe = (ledger: ModeLedger, chunk: string): ModeLedger =>
  MODES.filter(([on, off]) => {
    const turnedOn = chunk.lastIndexOf(on);
    const turnedOff = chunk.lastIndexOf(off);
    return turnedOn === turnedOff ? ledger.includes(off) : turnedOn > turnedOff;
  }).map(([, off]) => off);

/** The bytes that reset every mode still on, latest first. */
export const resetBytes = (ledger: ModeLedger): string =>
  ledger.toReversed().join("");

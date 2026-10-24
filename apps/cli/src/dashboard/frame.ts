import { cell } from "../command-line/index.js";

import type { ScreenSize } from "./terminal.js";

const MIN_COLUMNS = 80;
const MIN_ROWS = 24;

const statusLine = (profile: string): string =>
  `Maia dashboard | profile: ${cell(profile)}`;

const TREE_NOTICE = "The Tree arrives in a later version.";

/** What `--plain` prints: the status line, then the Tree notice. */
export const plainLines = (profile: string): readonly string[] => [
  statusLine(profile),
  TREE_NOTICE,
];

/** The one static frame; a smaller terminal gets one line that says what size it needs. */
export const frameLines = (
  profile: string,
  { columns, rows }: ScreenSize,
): readonly string[] =>
  columns < MIN_COLUMNS || rows < MIN_ROWS
    ? [
        `Maia dashboard needs a terminal of ${String(MIN_COLUMNS)}x${String(MIN_ROWS)} or more; this one is ${String(columns)}x${String(rows)}.`,
      ]
    : [`${statusLine(profile)} | q quits`, TREE_NOTICE];

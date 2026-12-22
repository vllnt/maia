import { cell } from "../command-line/index.js";

import type { ScreenSize } from "./terminal/index.js";
import { tooSmall } from "./tree/index.js";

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
  size: ScreenSize,
): readonly string[] => {
  const small = tooSmall(size);
  return small === undefined
    ? [`${statusLine(profile)} | q quits`, TREE_NOTICE]
    : [small];
};

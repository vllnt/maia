/**
 * Text a host or a protocol peer controls, built to forge terminal output: a
 * line break and a tab that start a fake approval, a zero-width space, clear
 * screen, a C1 sequence introducer, a right-to-left override, a line
 * separator and a tag character.
 */
export const FORGED = [
  "before",
  String.fromCodePoint(10),
  "APPROVED",
  String.fromCodePoint(9),
  "operator",
  String.fromCodePoint(8203),
  String.fromCodePoint(27),
  "[2J",
  String.fromCodePoint(155),
  String.fromCodePoint(8238),
  String.fromCodePoint(8232),
  String.fromCodePoint(917_601),
  "after",
].join("");

/** A zero-width space, a line separator, a right-to-left override and a tag character: four invisible characters. */
export const INVISIBLE = [8203, 8232, 8238, 917_601]
  .map((point) => String.fromCodePoint(point))
  .join("");

/**
 * True when printed text holds a control, format or separator character, or
 * starts a line or a cell with the forged approval. The tabs and line breaks
 * the CLI writes between its own cells and lines are fine.
 */
export const leaksForged = (text: string): boolean =>
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replaceAll(/[\t\n]/gu, "")) ||
  /(?:^|\t)APPROVED/mu.test(text);

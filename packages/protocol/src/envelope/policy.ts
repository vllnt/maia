export const MAIA_PROTOCOL_VERSION = "maia.protocol/v1alpha1" as const;

export const PROTOCOL_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;

export const PROTOCOL_ERROR_CODE_PATTERN =
  /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u;

const FORMAT_CHARACTER = /^\p{Cf}$/u;
/** Zero-width non-joiner and joiner: format characters some scripts and emoji need. */
const JOINERS: ReadonlySet<number> = new Set([8204, 8205]);

/**
 * A character one line of person-readable text excludes: a terminal control
 * (C0, DEL, C1), a line or paragraph separator, or an invisible format
 * character such as a bidirectional override, except the zero-width joiner
 * and non-joiner.
 */
export const isControlCharacter = (character: string): boolean => {
  const point = character.codePointAt(0) ?? 0;
  return (
    point <= 31 ||
    (point >= 127 && point <= 159) ||
    point === 8232 ||
    point === 8233 ||
    (FORMAT_CHARACTER.test(character) && !JOINERS.has(point))
  );
};

/** Whether text holds any character `isControlCharacter` names. */
export const hasControlCharacter = (text: string): boolean =>
  Array.from(text, isControlCharacter).includes(true);

const trailerLine = /^([\dA-Za-z-]+)[\t ]*:(.*)$/u;
const continuationLine = /^[\t ]/u;
const hyphenatedKey = /^[\dA-Za-z]+(?:-[\dA-Za-z]+)+$/u;
const paragraphBreak = /\0|\n(?:[\t ]*\n)+/u;

/**
 * The merge queue writes a squash message from the pull request description
 * and wraps each line at this width, word by word, with plain line breaks. A
 * long trailer reaches main as two or more unindented lines.
 */
const wrapWidth = 72;

/** @typedef {ReadonlyArray<readonly [string, string]>} Trailers */

/**
 * Whether the wrap could have moved `line` down from the line above it: that
 * line fits the width, and the first word of `line` no longer fitted on it.
 * @param {string} above @param {string} line
 */
const wrappedFrom = (above, line) =>
  above.length <= wrapWidth &&
  above.length + 1 + (line.split(/[\t ]/u)[0]?.length ?? 0) > wrapWidth;

/**
 * Adds a paragraph's next line to its trailers. The first line must be a
 * `Key: value` line, or the paragraph is prose and holds none. A later
 * `Key: value` line starts a trailer when its key has a hyphen
 * (`Growth-Accepted`) or when the wrap cannot have put it there; any other
 * line continues the value above it, indented or not. So the wrapped rest of
 * a trailer that happens to start with a word and a colon (`steer: the ...`)
 * stays part of that trailer.
 * @param {Trailers | undefined} trailers @param {string} line
 * @param {string} above The line before `line` in the paragraph, or none.
 * @returns {Trailers | undefined}
 */
const addLine = (trailers, line, above) => {
  if (trailers === undefined) return trailers;
  const last = trailers.at(-1);
  const match = continuationLine.test(line)
    ? undefined
    : (trailerLine.exec(line) ?? undefined);
  const key = match?.[1];
  const value = match?.[2];
  if (
    key !== undefined &&
    value !== undefined &&
    (last === undefined || hyphenatedKey.test(key) || !wrappedFrom(above, line))
  ) {
    return [...trailers, [key, value.trim()]];
  }
  return last === undefined
    ? undefined
    : [...trailers.slice(0, -1), [last[0], `${last[1]} ${line.trim()}`.trim()]];
};

/**
 * The trailers of one paragraph; a paragraph of prose has none.
 * @param {string} paragraph @returns {Trailers}
 */
const paragraphTrailers = (paragraph) => {
  const lines = paragraph.split("\n").filter((line) => line !== "");
  return (
    lines.reduce(
      (trailers, line, index) =>
        addLine(trailers, line, lines[index - 1] ?? ""),
      /** @type {Trailers | undefined} */ ([]),
    ) ?? []
  );
};

/**
 * The values of a key's trailers in the messages `git log -z --format=%B`
 * prints. A squash merge stacks the message of each squashed commit, so the
 * trailers of any commit but the last land mid-message, where Git's trailer
 * parser no longer looks; this reads every paragraph. A trailer paragraph
 * starts with a `Key: value` line; the lines after it are further trailers or
 * the wrapped rest of the one above. The key ignores case, and a key that
 * starts a later line of prose counts for nothing.
 * @param {string} log @param {string} key
 * @returns {ReadonlyArray<string>}
 */
export const trailerValues = (log, key) =>
  log
    .replaceAll("\r\n", "\n")
    .split(paragraphBreak)
    .flatMap((paragraph) => paragraphTrailers(paragraph))
    .flatMap(([name, value]) =>
      name.toLowerCase() === key.toLowerCase() && value !== "" ? [value] : [],
    );

/**
 * The values of a key's trailers in a pull request description: its last
 * paragraph alone, where the merge queue's squash message keeps trailers. A
 * last paragraph whose first line is not a trailer has none.
 * @param {string} description @param {string} key
 * @returns {ReadonlyArray<string>}
 */
export const descriptionTrailerValues = (description, key) =>
  trailerValues(
    description
      .replaceAll("\r\n", "\n")
      .trimEnd()
      .split(paragraphBreak)
      .at(-1) ?? "",
    key,
  );

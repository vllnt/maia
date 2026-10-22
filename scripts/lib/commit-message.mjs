const trailerLine = /^([\dA-Za-z-]+)[\t ]*:(.*)$/u;
const continuationLine = /^[\t ]/u;
const paragraphBreak = /\0|\n(?:[\t ]*\n)+/u;

/** @typedef {ReadonlyArray<readonly [string, string]>} Trailers */

/**
 * Adds a paragraph's next line to its trailers: an indented line continues
 * the last value, and a line that is neither voids the paragraph.
 * @param {Trailers | undefined} trailers @param {string} line
 * @returns {Trailers | undefined}
 */
const addLine = (trailers, line) => {
  const last = trailers?.at(-1);
  if (trailers === undefined) return trailers;
  if (last !== undefined && continuationLine.test(line)) {
    return [
      ...trailers.slice(0, -1),
      [last[0], `${last[1]} ${line.trim()}`.trim()],
    ];
  }
  const match = trailerLine.exec(line);
  return match?.[1] === undefined || match[2] === undefined
    ? undefined
    : [...trailers, [match[1], match[2].trim()]];
};

/**
 * The values of a key's trailers in the messages `git log -z --format=%B`
 * prints. A squash merge stacks the message of each squashed commit, so the
 * trailers of any commit but the last land mid-message, where Git's trailer
 * parser no longer looks; this reads every paragraph. A trailer paragraph
 * holds nothing but `Key: value` lines and their indented continuations, as
 * in Git, and the key ignores case, so a key that starts a line of prose
 * counts for nothing.
 * @param {string} log @param {string} key
 * @returns {ReadonlyArray<string>}
 */
export const trailerValues = (log, key) =>
  log
    .replaceAll("\r\n", "\n")
    .split(paragraphBreak)
    .flatMap(
      (paragraph) =>
        paragraph
          .split("\n")
          .filter((line) => line !== "")
          .reduce(
            (trailers, line) => addLine(trailers, line),
            /** @type {Trailers | undefined} */ ([]),
          ) ?? [],
    )
    .flatMap(([name, value]) =>
      name.toLowerCase() === key.toLowerCase() && value !== "" ? [value] : [],
    );

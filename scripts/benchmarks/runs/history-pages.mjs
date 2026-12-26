/** The most messages one `maia session history read` call returns. */
const PAGE = 50;

/** The most messages the benchmarks read of one transcript. */
const MOST_MESSAGES = 2000;

/**
 * Runs `next` on `value`, after a promise resolves, so one reader serves
 * a verifier's synchronous calls and the runner's asynchronous ones.
 * @param {unknown} value @param {(value: unknown) => unknown} next
 */
const andThen = (value, next) =>
  value instanceof Promise ? value.then(next) : next(value);

/**
 * A Session's whole transcript, read page by page: `maia session history
 * read` returns at most `PAGE` messages a call and names the next page's
 * offset until the last page. `readPage` runs the CLI with the arguments
 * it gets and returns the command's result, or a promise of it; the
 * transcript comes back the same way.
 * @param {string} id @param {(arguments_: ReadonlyArray<string>) => unknown} readPage @param {number} [offset]
 * @returns {unknown}
 */
export const wholeHistory = (id, readPage, offset = 0) => {
  if (offset >= MOST_MESSAGES)
    throw new Error(`${id} holds more messages than the benchmarks read`);
  const page = readPage([
    "session",
    "history",
    "read",
    id,
    "--limit",
    String(PAGE),
    "--offset",
    String(offset),
  ]);
  return andThen(page, (result) => {
    const { messages = [], nextOffset } =
      /** @type {{ messages?: ReadonlyArray<unknown>; nextOffset?: unknown }} */ (
        result
      );
    if (typeof nextOffset !== "number") return messages;
    if (nextOffset <= offset)
      throw new Error(
        `${id}: the page at ${String(offset)} names the next page at ${String(nextOffset)}, not after it`,
      );
    return andThen(wholeHistory(id, readPage, nextOffset), (rest) => [
      ...messages,
      .../** @type {ReadonlyArray<unknown>} */ (rest),
    ]);
  });
};

/**
 * A place in the order every listing shares: newest first and, at one time, by
 * key. A page continues after a position: older rows, and rows at that time
 * with a later key.
 */
export type Position = {
  readonly key: string;
  readonly time: number;
};

/**
 * Which sessions a vendor listing keeps: those active at or after `since` and,
 * when resuming a page, those after `after`. A listing reads the rows before
 * `after` and drops them. `keyOf` names a native ID in the shared order.
 */
export type ListingWindow = {
  readonly after?: Position;
  readonly keyOf: (nativeId: string) => string;
  readonly since: number;
};

/** True when a row at `time` with `key` follows `position` in the order. */
export const follows = (
  position: Position | undefined,
  time: number,
  key: string,
): boolean =>
  position === undefined ||
  time < position.time ||
  (time === position.time && key > position.key);

/** Orders positions newest first, then by key. */
export const comparePositions = (left: Position, right: Position): number => {
  if (left.time !== right.time) return right.time - left.time;
  if (left.key === right.key) return 0;
  return left.key < right.key ? -1 : 1;
};

/** What a listing kept, and where to resume when the window held more. */
export type Cut<TRow> = {
  readonly kept: readonly TRow[];
  /** Set when later rows remain: resume after this position, the last row kept. */
  readonly resumeAfter?: Position;
};

/** What `cutWindow` needs: the row limit, whether the store holds more, and a row's position. */
export type CutRule<TRow> = {
  readonly limit: number;
  readonly more: boolean;
  readonly positionOf: (row: TRow) => Position;
};

/**
 * Keeps the first `limit` rows in the shared order and says where to resume.
 * Rows that share a time split across pages by key, so each shows once. A
 * window with nothing readable (the store held more than a listing may read
 * before it reached the window) resumes at the end of time and ends the walk.
 */
export const cutWindow = <TRow>(
  rows: readonly TRow[],
  { limit, more, positionOf }: CutRule<TRow>,
): Cut<TRow> => {
  const sorted = rows.toSorted((left, right) =>
    comparePositions(positionOf(left), positionOf(right)),
  );
  if (!more && sorted.length <= limit) return { kept: sorted };
  const kept = sorted.slice(0, limit);
  const last = kept.at(-1);
  return {
    kept,
    resumeAfter: last === undefined ? { key: "", time: 0 } : positionOf(last),
  };
};

/**
 * True when a listing has read enough: `limit` rows, and a last row of the
 * latest page that is older than the row at the limit, so no row at the cut
 * time waits on a later page.
 */
export const filled = (
  times: readonly number[],
  limit: number,
  tailTime: number,
): boolean => {
  const edge = times.toSorted((left, right) => right - left)[limit - 1];
  return edge !== undefined && tailTime < edge;
};

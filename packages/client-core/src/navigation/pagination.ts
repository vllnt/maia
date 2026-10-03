/**
 * One page of a collection: which items show and how to say so. `page` is
 * zero-based here; the URL and the label count from one.
 */
export type PageWindow = {
  /** Exclusive end index of the shown items. */
  readonly end: number;
  readonly hasNext: boolean;
  readonly hasPrevious: boolean;
  readonly page: number;
  readonly pageCount: number;
  readonly pageSize: number;
  /** Inclusive start index of the shown items. */
  readonly start: number;
  readonly total: number;
};

/** A page never holds fewer rows than this, even in a short window. */
export const MIN_PAGE_SIZE = 3;
/** A page never holds more rows than this, even in a tall window. */
export const MAX_PAGE_SIZE = 50;

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

/** The page that holds `page`, clamped to the pages the total has. */
export const pageWindow = (input: {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}): PageWindow => {
  const pageSize = Math.max(1, Math.floor(input.pageSize));
  const total = Math.max(0, Math.floor(input.total));
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = clamp(Math.floor(input.page), 0, pageCount - 1);
  const start = page * pageSize;
  return {
    end: Math.min(total, start + pageSize),
    hasNext: page < pageCount - 1,
    hasPrevious: page > 0,
    page,
    pageCount,
    pageSize,
    start,
    total,
  };
};

/**
 * The number of fixed-pitch rows that fit the space a list has, so a page fills the
 * window without scrolling. `pitch` is a row plus its gap.
 */
export const fitPageSize = (available: number, pitch: number): number =>
  !Number.isFinite(available) || available <= 0 || pitch <= 0
    ? MIN_PAGE_SIZE
    : clamp(Math.floor(available / pitch), MIN_PAGE_SIZE, MAX_PAGE_SIZE);

/**
 * The page that still shows the first item of `window` after the page size
 * changes, so a resize never jumps to unrelated rows.
 */
export const repage = (window: PageWindow, pageSize: number): number =>
  Math.floor(window.start / Math.max(1, Math.floor(pageSize)));

const count = (value: number): string => value.toLocaleString("en-US");

/** `7–12 of 12`; an empty collection reads `0 of 0`. */
export const rangeLabel = (window: PageWindow): string =>
  window.total === 0
    ? "0 of 0"
    : `${count(window.start + 1)}–${count(window.end)} of ${count(window.total)}`;

/** `2 / 2`: the one-based page and the page count. */
export const pageLabel = (window: PageWindow): string =>
  `${count(window.page + 1)} / ${count(window.pageCount)}`;

/**
 * TEST INFRASTRUCTURE. The owner's list budgets (4 Dec 2026) and the check
 * that names every value past one. A long chat shows its newest messages
 * within 500 ms of the Node's answer and scrolls at 60 fps; any list's first
 * page takes under 200 ms at the Node; the DOM holds the rows the viewport
 * shows, not the whole list. A list or read that failed misses every budget.
 */
import type { ListSummary } from "./scenarios.ts";

export const BUDGETS = {
  /** Newest messages on screen after the read that brought them, ms. */
  afterReadMs: 500,
  /** A first page's p95 at the Node, through the SDK on loopback, ms. */
  firstPageMs: 200,
  /** Rows in the DOM: three viewports of rows and 30 more, for overscan and group headers. */
  rows: "3 × visible rows + 30",
  /** Mean frames per second of a 2 s scroll from end to end; 55 leaves room for timer jitter at 60 Hz. */
  scrollFps: 55,
} as const;

type List = ListSummary;

type Read =
  | { readonly error: string; readonly name: string }
  | { readonly name: string; readonly p95Ms: number };

const rowsBudget = (visibleRows: number) => visibleRows * 3 + 30;

const chatOver = (name: string, list: Exclude<List, { failed: string }>) => [
  ...((list.afterReadMs ?? Infinity) > BUDGETS.afterReadMs
    ? [
        `${name} after read ${String(list.afterReadMs)} ms > ${String(BUDGETS.afterReadMs)} ms`,
      ]
    : []),
  ...((list.scroll.fps ?? 0) < BUDGETS.scrollFps
    ? [
        `${name} scroll ${String(list.scroll.fps)} fps < ${String(BUDGETS.scrollFps)}`,
      ]
    : []),
];

const listOver = (name: string, list: List): readonly string[] => {
  if (list.failed !== undefined) return [`${name} ${list.failed}`];
  const rows = list.rows ?? 0;
  const budget = rowsBudget(list.visibleRows ?? 0);
  return [
    ...(name.startsWith("chat") ? chatOver(name, list) : []),
    ...(rows > budget
      ? [`${name} rows in the DOM ${String(rows)} > ${String(budget)}`]
      : []),
  ];
};

/** Every value past its budget, as "<what> <value> > <budget>". */
export const overBudget = (
  lists: Readonly<Record<string, List>>,
  reads: readonly Read[],
): readonly string[] => [
  ...Object.entries(lists).flatMap(([name, list]) => listOver(name, list)),
  ...reads.flatMap((read) => {
    if ("error" in read) return [`${read.name} failed: ${read.error}`];
    return read.p95Ms > BUDGETS.firstPageMs
      ? [
          `${read.name} p95 ${String(read.p95Ms)} ms > ${String(BUDGETS.firstPageMs)} ms`,
        ]
      : [];
  }),
];

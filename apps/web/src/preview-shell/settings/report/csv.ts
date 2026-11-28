const FORMULA = /^[\t\r+=@-]/u;
const NEEDS_QUOTES = /[\n\r",]/u;

/** One cell as CSV. A leading formula character gets a quote prefix; a comma, quote or line break wraps the cell in quotes. */
const cellText = (cell: string): string => {
  const safe = FORMULA.test(cell) ? `'${cell}` : cell;
  return NEEDS_QUOTES.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** Rows of cells as CSV text, one line per row. */
export const csvText = (rows: readonly (readonly string[])[]): string =>
  rows.map((row) => row.map((cell) => cellText(cell)).join(",")).join("\n");

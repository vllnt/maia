/** A count as people read it: `1284` is `1,284`. */
export const formatCount = (count: number): string =>
  count.toLocaleString("en-US");

/** The visible "All 12 ›" link text and its spoken name. */
export const sectionLink = (
  title: string,
  total: number,
): { readonly label: string; readonly text: string } => ({
  label: `Show all ${formatCount(total)} in ${title}`,
  text: `All ${formatCount(total)} ›`,
});

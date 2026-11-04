/**
 * Page bytes the journal spends per row beyond the payload: the table and its
 * three indexes, from SQLite's `dbstat`, minus payload bytes, divided by the
 * row count. Measured by the `events.row_overhead.bytes` benchmark; see
 * https://maia-os.vllnt.com/en/docs/reference/events, "Retention".
 */
export const rowOverheadBytes = 264;

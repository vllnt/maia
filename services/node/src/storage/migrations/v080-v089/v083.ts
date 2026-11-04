/**
 * The harness signal on a turn: what the running turn's harness reported last
 * (`compacting` or `rate_limited`), NULL when it reported none. A signal
 * belongs to its turn, so a turn that ends or a Node that restarts needs no
 * clearing and a stale signal never reaches the next turn. The column has no
 * CHECK list: a reader decodes it through the closed signal schema and shows
 * an unrecognized value as `unknown`.
 */
export const migrationEightyThreeSql = `
ALTER TABLE session_turns ADD COLUMN signal TEXT;
`;

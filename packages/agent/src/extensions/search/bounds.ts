// Provenance: a reviewed port of an earlier private harness configuration extensions/pi-search/bounds.ts
// at commit b90808fbd2e51301ab8351367c69c5166c44ead7 (D-069).

/** The hit limit when a call names none. */
export const DEFAULT_SEARCH_LIMIT = 80;
/** The highest hit limit one call may request. */
export const MAXIMUM_SEARCH_LIMIT = 200;

export type SearchLimitInput = {
  readonly glob?: string;
  readonly limit?: number;
  readonly path?: string;
};

export type SearchLimit =
  | { readonly error: string; readonly ok: false }
  | { readonly limit: number; readonly ok: true };

const scoped = (input: SearchLimitInput): boolean =>
  (input.path?.trim() ?? "").length > 0 ||
  (input.glob?.trim() ?? "").length > 0;

/**
 * Applies the default hit limit and rejects a raise above 200, or above
 * 80 without a `path` or `glob` that narrows the search.
 */
export const resolveSearchLimit = (input: SearchLimitInput): SearchLimit => {
  if (input.limit === undefined) {
    return { limit: DEFAULT_SEARCH_LIMIT, ok: true };
  }
  if (!Number.isFinite(input.limit) || input.limit < 1) {
    return { error: "The search limit must be a positive number.", ok: false };
  }
  const limit = Math.floor(input.limit);
  if (limit > MAXIMUM_SEARCH_LIMIT) {
    return {
      error: `The search limit is at most ${String(MAXIMUM_SEARCH_LIMIT)}; narrow the path or glob instead.`,
      ok: false,
    };
  }
  if (limit > DEFAULT_SEARCH_LIMIT && !scoped(input)) {
    return {
      error: `A search limit above ${String(DEFAULT_SEARCH_LIMIT)} needs a path or glob.`,
      ok: false,
    };
  }
  return { limit, ok: true };
};

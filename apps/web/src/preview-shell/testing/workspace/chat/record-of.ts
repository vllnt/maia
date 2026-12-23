/** A record keyed by ids: entries let the keys keep their hyphens. */
export const recordOf = <TValue>(
  entries: readonly (readonly [string, TValue])[],
): Readonly<Record<string, TValue>> => Object.fromEntries(entries);

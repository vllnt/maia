/** Selection steps the picker and the mention menu share, as pure functions. */

/** The next active row after an arrow press; wraps at both ends; -1 when the list is empty. */
export const moveActive = (active: number, delta: number, length: number) => {
  if (length === 0) return -1;
  if (active < 0) return delta < 0 ? length - 1 : 0;
  return (((active + delta) % length) + length) % length;
};

/**
 * The selection after choosing `id`: a multi-select picker toggles it, a
 * single-select picker replaces the selection with it.
 */
export const toggleSelected = (
  selected: readonly string[],
  id: string,
  multiple: boolean,
): readonly string[] => {
  if (!multiple) return [id];
  return selected.includes(id)
    ? selected.filter((each) => each !== id)
    : [...selected, id];
};

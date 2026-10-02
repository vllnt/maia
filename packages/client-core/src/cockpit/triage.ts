/**
 * Keyboard selection in a list that the Node can reorder at any moment.
 * Selection follows the exact item ID; when the item leaves the list the
 * selection moves to the item that took its place, never to a stale ID.
 */
export type TriageSelection = {
  /** Where the selection sat, to recover a neighbour when its item leaves. */
  readonly position: number;
  /** The selected ID, or none for an empty list. */
  readonly selectedId?: string;
};

export const emptySelection: TriageSelection = { position: 0 };

const at = (ids: readonly string[], position: number): TriageSelection => {
  if (ids.length === 0) return emptySelection;
  const clamped = Math.min(Math.max(0, position), ids.length - 1);
  const selectedId = ids[clamped];
  return selectedId === undefined
    ? emptySelection
    : { position: clamped, selectedId };
};

/**
 * Keeps the selection on its ID, or on its old position when it left. No
 * selection stays none: a list never selects a row by itself.
 */
export const reconcileSelection = (
  ids: readonly string[],
  selection: TriageSelection,
): TriageSelection => {
  if (selection.selectedId === undefined) return emptySelection;
  const position = ids.indexOf(selection.selectedId);
  return at(ids, position === -1 ? selection.position : position);
};

/**
 * Moves by `delta` rows and stops at either end. The first move from no
 * selection selects the first row.
 */
export const moveSelection = (
  ids: readonly string[],
  selection: TriageSelection,
  delta: number,
): TriageSelection => {
  if (selection.selectedId === undefined) return at(ids, 0);
  const current = reconcileSelection(ids, selection);
  return at(ids, current.position + delta);
};

export const selectId = (
  ids: readonly string[],
  id: string,
): TriageSelection => {
  const position = ids.indexOf(id);
  return position === -1 ? emptySelection : at(ids, position);
};

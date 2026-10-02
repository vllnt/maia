import { useEffect, useRef } from "react";

/** A row's focus handle, so the keyboard can move real focus to it. */
export type RowHandle = { readonly focus: () => void };

/**
 * Moves real keyboard focus to the selected row when `focusRequest`
 * changes (a roving focus), so a screen reader follows j and k.
 */
export const useRowFocus = (selected: {
  readonly focusRequest: number;
  readonly id?: string;
}) => {
  const rows = useRef(new Map<string, RowHandle>());
  const { focusRequest, id } = selected;
  useEffect(() => {
    if (focusRequest > 0 && id !== undefined) rows.current.get(id)?.focus();
  }, [focusRequest, id]);
  const register = (rowId: string) => (handle: null | RowHandle) => {
    if (handle === null) rows.current.delete(rowId);
    else rows.current.set(rowId, handle);
  };
  return register;
};

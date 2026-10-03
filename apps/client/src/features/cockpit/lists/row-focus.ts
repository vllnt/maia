import { useEffect, useRef } from "react";

/** A row's focus handle, so the keyboard can move real focus to it. */
export type RowHandle = { readonly focus: () => void };

/**
 * Moves real keyboard focus to the selected row when `focusRequest`
 * changes (a roving focus), so a screen reader follows j and k. A row that
 * mounts later, such as after a page measures its space, takes a focus
 * still owed to it.
 */
export const useRowFocus = (selected: {
  readonly focusRequest: number;
  readonly id?: string;
}) => {
  const rows = useRef(new Map<string, RowHandle>());
  const owed = useRef<string>(undefined);
  const { focusRequest, id } = selected;
  useEffect(() => {
    if (focusRequest === 0 || id === undefined) return;
    const row = rows.current.get(id);
    if (row === undefined) owed.current = id;
    else {
      owed.current = undefined;
      row.focus();
    }
  }, [focusRequest, id]);
  const register = (rowId: string) => (handle: null | RowHandle) => {
    if (handle === null) {
      rows.current.delete(rowId);
      return;
    }
    rows.current.set(rowId, handle);
    if (owed.current === rowId) {
      owed.current = undefined;
      handle.focus();
    }
  };
  return register;
};

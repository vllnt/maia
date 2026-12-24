/**
 * Whether a dock shows, as the dock's layout and the frame's pane each see
 * it. `pane` is absent until the group has reported its first layout.
 */
export type DockSides = { readonly dock: boolean; readonly pane?: boolean };

export type SyncStep =
  "collapse-pane" | "expand-pane" | "fold-dock" | "unfold-dock";

/**
 * What brings a dock and the pane that holds it back into step. A drag that
 * collapses or reopens the pane moves the dock; anything else (the dock's
 * own buttons, a shortcut, the first render) moves the pane. Nothing moves
 * until the group has reported a layout, and its first report is never a
 * drag: on a reload it reports its default size before the stored one, and
 * reading that as a drag folded a stored open dock.
 */
export const syncStepOf = (
  seen: DockSides | undefined,
  now: DockSides,
): SyncStep | undefined => {
  if (now.pane === undefined || now.dock === now.pane) return undefined;
  const paneMoved =
    seen?.dock === now.dock &&
    seen.pane !== undefined &&
    seen.pane !== now.pane;
  if (paneMoved) return now.pane ? "unfold-dock" : "fold-dock";
  return now.dock ? "expand-pane" : "collapse-pane";
};

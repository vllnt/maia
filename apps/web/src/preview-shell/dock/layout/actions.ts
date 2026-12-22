import { MOVE_LABEL } from "./catalog";
import {
  closePane,
  type DockId,
  type DockLayout,
  dockOf,
  isPinned,
  movePane,
  otherDock,
  type PaneKind,
  toggleMaximized,
} from "./layout";

export type PaneActionId =
  "close" | "maximize" | "move-dock" | "move-left" | "move-right";

/** One entry of a tab's menu: its words, whether it applies, and the layout it leads to. */
export type PaneAction = {
  readonly apply: (layout: DockLayout) => DockLayout;
  readonly disabled: boolean;
  readonly id: PaneActionId;
  readonly label: string;
};

/** Where a tab sits: its dock, its index and the count of tabs in the dock. */
type Spot = {
  readonly count: number;
  readonly dock: DockId;
  readonly index: number;
};

const reorderActionsOf = (
  pane: PaneKind,
  { count, dock, index }: Spot,
): readonly PaneAction[] => [
  {
    apply: (current) => movePane(current, pane, { dock, index: index - 1 }),
    disabled: index === 0,
    id: "move-left",
    label: "Move left",
  },
  {
    apply: (current) => movePane(current, pane, { dock, index: index + 2 }),
    disabled: index === count - 1,
    id: "move-right",
    label: "Move right",
  },
];

/** Maximize or restore the pane's dock, and close the pane, except for a pinned one. */
const sizeActionsOf = (
  layout: DockLayout,
  pane: PaneKind,
  dock: DockId,
): readonly PaneAction[] => [
  {
    apply: (current) => toggleMaximized(current, dock),
    disabled: false,
    id: "maximize",
    label: layout.maximized === dock ? "Restore panel size" : "Maximize panel",
  },
  ...(isPinned(pane)
    ? []
    : [
        {
          apply: (current: DockLayout) => closePane(current, pane),
          disabled: false,
          id: "close" as const,
          label: "Close",
        },
      ]),
];

/**
 * The menu of a pane's tab, the same in its right-click menu and in its
 * dock's "more" menu: move it to the other dock, one place left or right,
 * let its dock fill the area, close it. A pane in no dock has none.
 */
export const paneActionsOf = (
  layout: DockLayout,
  pane: PaneKind,
): readonly PaneAction[] => {
  const dock = dockOf(layout, pane);
  if (dock === undefined) return [];
  const { panes } = layout[dock];
  const other = otherDock(dock);
  const spot = { count: panes.length, dock, index: panes.indexOf(pane) };
  return [
    {
      apply: (current) => movePane(current, pane, { dock: other }),
      disabled: false,
      id: "move-dock",
      label: MOVE_LABEL[other],
    },
    ...reorderActionsOf(pane, spot),
    ...sizeActionsOf(layout, pane, dock),
  ];
};

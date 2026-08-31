import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";

import type {
  PaneSplitDirection,
  WorkbenchTabId,
  WorkbenchTabNavigation,
} from "./workspace-model";

export type PaneDropPlacement = "center" | PaneSplitDirection;

export type TabDragPayload = {
  sourcePaneId: string;
  tabId: WorkbenchTabId;
};

export type PaneDropTargetProps = {
  accessibilityLabel: string;
  allowSplit?: boolean;
  children: ReactNode;
  onDrop: (payload: TabDragPayload, placement: PaneDropPlacement) => void;
  targetPaneId: string;
};

export type WorkbenchTabDragSourceProps = {
  accessibilityLabel?: string;
  children: ReactNode;
  onClose?: () => void;
  onDrop?: (payload: TabDragPayload) => void;
  onKeyboardNavigate?: (direction: WorkbenchTabNavigation) => void;
  onPress: () => void;
  payload: TabDragPayload;
  selected: boolean;
  style: StyleProp<ViewStyle>;
};

export type PaneDividerProps = {
  axis: "horizontal" | "vertical";
  onResize: (delta: number) => void;
  splitId: string;
  unit?: "fraction" | "pixel";
};

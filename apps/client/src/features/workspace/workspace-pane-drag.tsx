import { View } from "@tamagui/core";
import { Pressable } from "react-native";

import type {
  PaneDividerProps,
  PaneDropTargetProps,
  WorkbenchTabDragSourceProps,
} from "./workspace-pane-drag.contract";

export function PaneDropTarget(props: PaneDropTargetProps) {
  return props.children;
}

export function WorkbenchTabDragSource({
  accessibilityLabel,
  children,
  onPress,
  selected,
  style,
}: WorkbenchTabDragSourceProps) {
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      aria-selected={selected}
      onPress={onPress}
      style={({ pressed }) => [style, pressed && { opacity: 0.7 }]}
    >
      {children}
    </Pressable>
  );
}

export function PaneDivider({ axis, splitId }: PaneDividerProps) {
  return (
    <View
      accessibilityLabel={`Resize ${splitId}`}
      accessibilityRole="adjustable"
      style={
        axis === "horizontal"
          ? { backgroundColor: "transparent", width: 1 }
          : { backgroundColor: "transparent", height: 1 }
      }
    />
  );
}

export { type TabDragPayload } from "./workspace-pane-drag.contract";

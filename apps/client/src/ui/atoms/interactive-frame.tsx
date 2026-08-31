import { type ReactNode, useState } from "react";

import {
  type AccessibilityRole,
  Pressable,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { interactiveAccessibilityProps } from "./interactive-frame-accessibility";

export type InteractiveFrameState = {
  focused: boolean;
  pressed: boolean;
};

export type InteractiveFrameProps = {
  children: (state: InteractiveFrameState) => ReactNode;
  disabled?: boolean;
  label: string;
  onFocus?: () => void;
  onHoverIn?: () => void;
  onPress?: () => void;
  role?: AccessibilityRole;
  selected?: boolean;
  style?:
    | ((state: InteractiveFrameState) => StyleProp<ViewStyle>)
    | StyleProp<ViewStyle>;
};

export function InteractiveFrame({
  children,
  disabled = false,
  label,
  onFocus,
  onHoverIn,
  onPress,
  role,
  selected,
  style,
}: InteractiveFrameProps) {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      {...interactiveAccessibilityProps({ disabled, label, role, selected })}
      aria-selected={role === "tab" ? selected : undefined}
      onBlur={() => {
        setFocused(false);
      }}
      onFocus={() => {
        setFocused(true);
        onFocus?.();
      }}
      onHoverIn={onHoverIn}
      onPress={disabled ? undefined : onPress}
      style={({ pressed }) => [
        interactionBoundaryLayout,
        typeof style === "function" ? style({ focused, pressed }) : style,
      ]}
    >
      {({ pressed }) => children({ focused, pressed })}
    </Pressable>
  );
}

// React Native Pressable owns interaction semantics. This layout makes the
// Tamagui-styled child fill its allocated flex item without defining design.
const interactionBoundaryLayout = {
  alignItems: "stretch",
  justifyContent: "center",
} as const;

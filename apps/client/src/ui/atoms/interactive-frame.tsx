import { type ReactNode, type Ref, useState } from "react";

import {
  type AccessibilityRole,
  Pressable,
  type StyleProp,
  type View,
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
  focusRef?: Ref<View>;
  label: string;
  onFocus?: () => void;
  onHoverIn?: () => void;
  onPress?: () => void;
  /** A toggle's state, announced as `aria-pressed`. */
  pressed?: boolean;
  role?: AccessibilityRole;
  selected?: boolean;
  style?:
    | ((state: InteractiveFrameState) => StyleProp<ViewStyle>)
    | StyleProp<ViewStyle>;
};

export function InteractiveFrame({
  children,
  disabled = false,
  focusRef,
  label,
  onFocus,
  onHoverIn,
  onPress,
  pressed,
  role,
  selected,
  style,
}: InteractiveFrameProps) {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      {...interactiveAccessibilityProps({ disabled, label, role, selected })}
      aria-pressed={pressed}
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
      ref={focusRef}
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

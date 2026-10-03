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
  /** A pointer rests on the control; touch never sets it. */
  hovered: boolean;
  pressed: boolean;
};

export type InteractiveFrameProps = {
  children: (state: InteractiveFrameState) => ReactNode;
  /** A navigation control for the page a person is on: `aria-current="page"`. */
  current?: boolean;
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
  current = false,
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
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      {...interactiveAccessibilityProps({ disabled, label, role, selected })}
      aria-current={current ? "page" : undefined}
      aria-pressed={pressed}
      aria-selected={role === "tab" ? selected : undefined}
      onBlur={() => {
        setFocused(false);
      }}
      onFocus={() => {
        setFocused(true);
        onFocus?.();
      }}
      onHoverIn={() => {
        setHovered(true);
        onHoverIn?.();
      }}
      onHoverOut={() => {
        setHovered(false);
      }}
      onPress={disabled ? undefined : onPress}
      ref={focusRef}
      style={({ pressed }) => [
        interactionBoundaryLayout,
        typeof style === "function"
          ? style({ focused, hovered, pressed })
          : style,
      ]}
    >
      {({ pressed }) => children({ focused, hovered, pressed })}
    </Pressable>
  );
}

// React Native Pressable owns interaction semantics. This layout makes the
// Tamagui-styled child fill its allocated flex item without defining design.
const interactionBoundaryLayout = {
  alignItems: "stretch",
  justifyContent: "center",
} as const;

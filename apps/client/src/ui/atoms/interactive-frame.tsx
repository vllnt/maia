import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";

import {
  type AccessibilityRole,
  Pressable,
  type StyleProp,
  type View,
  type ViewStyle,
} from "react-native";

import { dismissOnKey } from "../../platform/hover-escape";

import { interactiveAccessibilityProps } from "./interactive-frame-accessibility";

export type InteractiveFrameState = {
  /** A key press hid what a `dismissible` control shows on hover or focus, until the next hover or focus. */
  dismissed: boolean;
  focused: boolean;
  /** Focus arrived without a press, as from the keyboard (`:focus-visible`). */
  focusVisible: boolean;
  /** A pointer rests on the control; touch never sets it. */
  hovered: boolean;
  pressed: boolean;
};

export type InteractiveFrameProps = {
  children: (state: InteractiveFrameState) => ReactNode;
  /** A navigation control for the page a person is on: `aria-current="page"`. */
  current?: boolean;
  disabled?: boolean;
  /**
   * The control shows something on hover or keyboard focus, such as a
   * tooltip, that the next key press hides without moving the pointer or
   * focus; an Escape that hides it does nothing else.
   */
  dismissible?: boolean;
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

/** Focus, keyboard focus, hover and Escape, with the handlers that track them. */
function useFrameState(
  dismissible: boolean,
  onFocus?: () => void,
  onHoverIn?: () => void,
): {
  readonly handlers: object;
  readonly state: Omit<InteractiveFrameState, "pressed">;
} {
  const [focused, setFocused] = useState(false);
  const [focusVisible, setFocusVisible] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  // A press that brings focus with it does not count as keyboard focus.
  const pointing = useRef(false);
  const showing = dismissible && (hovered || focusVisible) && !dismissed;
  useEffect(
    () =>
      showing
        ? dismissOnKey(() => {
            setDismissed(true);
          })
        : undefined,
    [showing],
  );
  return {
    handlers: {
      onBlur: () => {
        pointing.current = false;
        setFocused(false);
        setFocusVisible(false);
      },
      onFocus: () => {
        setFocused(true);
        setFocusVisible(!pointing.current);
        setDismissed(false);
        onFocus?.();
      },
      onHoverIn: () => {
        setHovered(true);
        setDismissed(false);
        onHoverIn?.();
      },
      onHoverOut: () => {
        setHovered(false);
      },
      onPressIn: () => {
        pointing.current = true;
      },
    },
    state: { dismissed, focused, focusVisible, hovered },
  };
}

export function InteractiveFrame({
  children,
  current = false,
  disabled = false,
  dismissible = false,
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
  const { handlers, state } = useFrameState(dismissible, onFocus, onHoverIn);
  return (
    <Pressable
      {...interactiveAccessibilityProps({ disabled, label, role, selected })}
      {...handlers}
      aria-current={current ? "page" : undefined}
      aria-pressed={pressed}
      aria-selected={role === "tab" ? selected : undefined}
      onPress={disabled ? undefined : onPress}
      ref={focusRef}
      style={({ pressed: pressing }) => [
        interactionBoundaryLayout,
        typeof style === "function"
          ? style({ ...state, pressed: pressing })
          : style,
      ]}
    >
      {({ pressed: pressing }) => children({ ...state, pressed: pressing })}
    </Pressable>
  );
}

// React Native Pressable owns interaction semantics. This layout makes the
// Tamagui-styled child fill its allocated flex item without defining design.
const interactionBoundaryLayout = {
  alignItems: "stretch",
  justifyContent: "center",
} as const;

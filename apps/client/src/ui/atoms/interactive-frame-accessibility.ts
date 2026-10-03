import type { AccessibilityRole, PressableProps } from "react-native";

export function interactiveAccessibilityProps(input: {
  disabled: boolean;
  label: string;
  role?: AccessibilityRole;
  selected?: boolean;
}): Pick<
  PressableProps,
  "accessibilityLabel" | "accessibilityRole" | "accessibilityState" | "disabled"
> {
  const { disabled, label, role = "button", selected } = input;
  return {
    accessibilityLabel: label,
    accessibilityRole: role,
    accessibilityState: {
      disabled,
      ...(selected === undefined ? {} : { selected }),
    },
    disabled,
  };
}

/** What a control shows over its variant as a person points, presses or waits. */
export type ControlVisualState =
  "disabled" | "filled" | "hover" | "pressed" | "rest" | "toggled";

/**
 * Filled controls dim on hover and press; surface and quiet ones tint. A
 * disabled filled or surface control flattens to the disabled fill, while a
 * disabled quiet one stays transparent and its label dims.
 */
export const controlVisualState = (state: {
  readonly disabled: boolean;
  readonly hovered: boolean;
  readonly kind: "filled" | "quiet" | "surface";
  readonly pressed: boolean;
  readonly toggled?: boolean;
}): ControlVisualState => {
  if (state.disabled) return state.kind === "quiet" ? "rest" : "disabled";
  // A toggled control keeps its filled look, so its icon stays readable.
  if (state.toggled === true && state.kind !== "filled") return "toggled";
  if (state.hovered || state.pressed) {
    if (state.kind === "filled") return "filled";
    return state.pressed ? "pressed" : "hover";
  }
  return state.toggled === true ? "toggled" : "rest";
};

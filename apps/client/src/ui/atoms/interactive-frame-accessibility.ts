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

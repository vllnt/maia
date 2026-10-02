import { getVariable, styled, useTheme, View } from "@tamagui/core";
import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";

import { elevation, icon } from "../theme";

import { Icon } from "./icon";
import type { IconGlyph } from "./icon-glyphs";
import { InteractiveFrame } from "./interactive-frame";

/**
 * `quiet` sits flat in a toolbar, `surface` is a raised 44 px square, and
 * `primary` is the round black send or voice action.
 */
export type IconButtonVariant = "primary" | "quiet" | "surface";

export type IconButtonProps = {
  /** A glyph, or custom content such as initials. */
  children?: ReactNode;
  disabled?: boolean;
  glyph?: IconGlyph;
  label: string;
  onPress?: () => void;
  /** Marks a toggle button and announces its on or off state. */
  pressed?: boolean;
  style?: StyleProp<ViewStyle>;
  variant?: IconButtonVariant;
};

const IconButtonFrame = styled(View, {
  alignItems: "center",
  borderColor: "transparent",
  borderRadius: "$control",
  borderWidth: 1,
  height: "$controlDefault",
  justifyContent: "center",
  name: "MaiaIconButton",
  variants: {
    variant: {
      primary: {
        backgroundColor: "$primary",
        borderColor: "$primary",
        borderRadius: "$pill",
        height: "$controlProminent",
        width: "$controlProminent",
      },
      quiet: { backgroundColor: "$controlQuiet" },
      surface: {
        backgroundColor: "$card",
        borderColor: "$border",
        boxShadow: elevation.d1,
      },
    },
    /** Applied after `variant`, since props resolve in order. */
    visualState: {
      disabled: {
        backgroundColor: "$disabled",
        borderColor: "$disabled",
        boxShadow: "none",
      },
      filled: { opacity: 0.84 },
      hover: { backgroundColor: "$hover" },
      pressed: { backgroundColor: "$pressed" },
      rest: {},
      toggled: { backgroundColor: "$accent" },
    },
    withFocus: {
      true: { borderColor: "$focusRing", borderWidth: 2 },
    },
  } as const,
  width: "$controlDefault",
});

const visualStateFor = (
  variant: IconButtonVariant,
  state: {
    readonly disabled: boolean;
    readonly hovered: boolean;
    readonly pressed: boolean;
    readonly toggled: boolean;
  },
) => {
  if (state.disabled) return "disabled";
  if (state.hovered || state.pressed) {
    if (variant === "primary") return "filled";
    return state.pressed ? "pressed" : "hover";
  }
  return state.toggled ? "toggled" : "rest";
};

/** A 44 px icon control; the label names it for every assistive technology. */
export function IconButton({
  children,
  disabled = false,
  glyph,
  label,
  onPress,
  pressed: toggled,
  style,
  variant = "quiet",
}: IconButtonProps) {
  const theme = useTheme();
  const color = getVariable(
    disabled
      ? theme.disabledForeground
      : variant === "primary"
        ? theme.primaryForeground
        : theme.foreground,
  );
  return (
    <InteractiveFrame
      disabled={disabled}
      label={label}
      onPress={onPress}
      {...(toggled === undefined ? {} : { pressed: toggled })}
      style={style}
    >
      {({ focused, hovered, pressed }) => (
        <IconButtonFrame
          variant={variant}
          visualState={visualStateFor(variant, {
            disabled,
            hovered,
            pressed,
            toggled: toggled === true,
          })}
          withFocus={focused}
        >
          {glyph === undefined ? null : (
            <Icon color={color} glyph={glyph} size={icon.default} />
          )}
          {children}
        </IconButtonFrame>
      )}
    </InteractiveFrame>
  );
}

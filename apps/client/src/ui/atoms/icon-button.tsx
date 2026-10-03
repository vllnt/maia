import { getVariable, styled, Text, useTheme, View } from "@tamagui/core";
import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";

import { elevation, icon, radius } from "../theme";

import { Icon } from "./icon";
import type { IconGlyph } from "./icon-glyphs";
import { InteractiveFrame } from "./interactive-frame";
import { controlVisualState } from "./interactive-frame-accessibility";

/**
 * `quiet` sits flat in a toolbar, `surface` is a raised 44 px square, and
 * `primary` is the round black send or voice action.
 */
export type IconButtonVariant = "primary" | "quiet" | "surface";

export type IconButtonProps = {
  /** A glyph, or custom content such as initials. */
  children?: ReactNode;
  /**
   * A navigation control for the page a person is on: announced as the
   * current page and drawn filled, never as a pressed toggle.
   */
  current?: boolean;
  disabled?: boolean;
  glyph?: IconGlyph;
  label: string;
  onPress?: () => void;
  /** Marks a toggle button and announces its on or off state. */
  pressed?: boolean;
  style?: StyleProp<ViewStyle>;
  /**
   * Shows the label above or below the icon while a pointer rests on it or
   * it has keyboard focus, until Escape; the label stays its accessible name.
   */
  tooltip?: "above" | "below";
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
      toggled: { backgroundColor: "$primary", borderColor: "$primary" },
    },
    withFocus: {
      true: { borderColor: "$focusRing", borderWidth: 2 },
    },
  } as const,
  width: "$controlDefault",
});

const KINDS = {
  primary: "filled",
  quiet: "quiet",
  surface: "surface",
} as const satisfies Record<IconButtonVariant, "filled" | "quiet" | "surface">;

/** A control's label drawn beside its icon; assistive technology reads the label already. */
function Tooltip({
  label,
  placement,
}: {
  readonly label: string;
  readonly placement: "above" | "below";
}) {
  return (
    <View
      alignItems="center"
      aria-hidden
      left={0}
      pointerEvents="none"
      position="absolute"
      right={0}
      {...(placement === "above"
        ? { bottom: "100%", paddingBottom: "$space2" }
        : { paddingTop: "$space2", top: "100%" })}
      zIndex={1}
    >
      <View
        backgroundColor="$primary"
        borderRadius="$label"
        paddingHorizontal="$space2"
        paddingVertical="$space1"
      >
        <Text
          color="$primaryForeground"
          fontFamily="$body"
          fontSize="$meta"
          fontWeight="500"
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
    </View>
  );
}

/** A 44 px icon control; the label names it for every assistive technology. */
export function IconButton({
  children,
  current = false,
  disabled = false,
  glyph,
  label,
  onPress,
  pressed,
  style,
  tooltip,
  variant = "quiet",
}: IconButtonProps) {
  const theme = useTheme();
  const toggled = pressed === true || current;
  const onDark = variant === "primary" || toggled;
  const color = getVariable(
    disabled
      ? theme.disabledForeground
      : onDark
        ? theme.primaryForeground
        : theme.foreground,
  );
  return (
    <InteractiveFrame
      current={current}
      disabled={disabled}
      dismissible={tooltip !== undefined}
      label={label}
      onPress={onPress}
      {...(pressed === undefined ? {} : { pressed })}
      // The browser's focus outline follows the control's corners.
      style={[
        { borderRadius: variant === "primary" ? radius.pill : radius.control },
        style,
      ]}
    >
      {({ dismissed, focused, focusVisible, hovered, pressed: pressing }) => (
        <IconButtonFrame
          variant={variant}
          visualState={controlVisualState({
            disabled,
            hovered,
            kind: KINDS[variant],
            pressed: pressing,
            toggled,
          })}
          withFocus={focused}
        >
          {glyph === undefined ? null : (
            <Icon color={color} glyph={glyph} size={icon.default} />
          )}
          {children}
          {tooltip !== undefined && (hovered || focusVisible) && !dismissed ? (
            <Tooltip label={label} placement={tooltip} />
          ) : undefined}
        </IconButtonFrame>
      )}
    </InteractiveFrame>
  );
}

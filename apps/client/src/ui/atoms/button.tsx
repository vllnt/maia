import { getVariable, styled, Text, useTheme, View } from "@tamagui/core";
import type { ReactNode } from "react";
import type { StyleProp, TextStyle, ViewStyle } from "react-native";

import { elevation, icon, radius } from "../theme";

import { Icon } from "./icon";
import type { IconGlyph } from "./icon-glyphs";
import {
  InteractiveFrame,
  type InteractiveFrameProps,
} from "./interactive-frame";
import { controlVisualState } from "./interactive-frame-accessibility";

type ButtonSize = "compact" | "default";
type ButtonVariant = "danger" | "ghost" | "primary" | "secondary";

export type ButtonProps = {
  accessibilityLabel?: string;
  children: ReactNode;
  disabled?: boolean;
  focusRef?: InteractiveFrameProps["focusRef"];
  icon?: IconGlyph;
  labelStyle?: StyleProp<TextStyle>;
  onPress?: () => void;
  /** Marks a toggle button and announces its on or off state. */
  pressed?: boolean;
  size?: ButtonSize;
  style?: StyleProp<ViewStyle>;
  variant?: ButtonVariant;
};

const ButtonFrame = styled(View, {
  alignItems: "center",
  borderRadius: "$control",
  borderWidth: 1,
  flexDirection: "row",
  justifyContent: "center",
  name: "MaiaButton",
  variants: {
    size: {
      /**
       * 32 px on the desktop layout, where a pointer aims. Below the
       * desktop breakpoint the theme's `mobile` media, the client's one
       * responsive source (no platform reports touch), grows it to the
       * 44 px touch target. The media entry comes last so it wins on native,
       * where styles resolve in order.
       */
      compact: {
        $mobile: { minHeight: "$controlDefault" },
        gap: "$space1",
        minHeight: "$controlCompact",
        paddingHorizontal: "$space3",
      },
      default: {
        gap: "$space2",
        minHeight: "$controlDefault",
        paddingHorizontal: "$space4",
      },
    },
    variant: {
      danger: {
        backgroundColor: "$destructive",
        borderColor: "$destructive",
      },
      ghost: {
        backgroundColor: "$controlQuiet",
        borderColor: "$controlQuiet",
      },
      primary: {
        backgroundColor: "$primary",
        borderColor: "$primary",
        boxShadow: elevation.d1,
      },
      secondary: {
        backgroundColor: "$secondary",
        borderColor: "$border",
        boxShadow: elevation.d1,
      },
    },
    /**
     * Applied after `variant` (props resolve in order): hover and press tint
     * quiet and surface buttons, filled ones dim, disabled flattens.
     */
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
});

const ButtonLabel = styled(Text, {
  fontFamily: "$body",
  fontWeight: "600",
  name: "MaiaButtonLabel",
  variants: {
    size: {
      compact: {
        fontSize: "$meta",
        lineHeight: "$meta",
      },
      default: {
        fontSize: "$control",
        lineHeight: "$control",
      },
    },
    variant: {
      danger: { color: "$destructiveForeground" },
      ghost: { color: "$foreground" },
      primary: { color: "$primaryForeground" },
      secondary: { color: "$secondaryForeground" },
    },
    withDisabled: {
      true: { color: "$disabledForeground" },
    },
  } as const,
});

const KINDS = {
  danger: "filled",
  ghost: "quiet",
  primary: "filled",
  secondary: "surface",
} as const satisfies Record<ButtonVariant, "filled" | "quiet" | "surface">;

export function Button({
  accessibilityLabel,
  children,
  disabled,
  focusRef,
  icon: glyph,
  labelStyle,
  onPress,
  pressed: toggled,
  size = "default",
  style,
  variant = "secondary",
}: ButtonProps) {
  const isDisabled = disabled === true;
  const theme = useTheme();
  const iconColor = getVariable(
    isDisabled
      ? theme.disabledForeground
      : variant === "danger"
        ? theme.destructiveForeground
        : variant === "ghost"
          ? theme.foreground
          : variant === "primary"
            ? theme.primaryForeground
            : theme.secondaryForeground,
  );
  return (
    <InteractiveFrame
      disabled={isDisabled}
      focusRef={focusRef}
      label={accessibilityLabel ?? String(children)}
      onPress={onPress}
      {...(toggled === undefined ? {} : { pressed: toggled })}
      // The browser's focus outline follows the control's corners.
      style={[{ borderRadius: radius.control }, style]}
    >
      {({ focused, hovered, pressed }) => (
        <ButtonFrame
          size={size}
          variant={variant}
          visualState={controlVisualState({
            disabled: isDisabled,
            hovered,
            kind: KINDS[variant],
            pressed,
            // A filled button already reads as on; quiet and surface ones tint.
            toggled: toggled === true && KINDS[variant] !== "filled",
          })}
          withFocus={focused}
        >
          {glyph === undefined ? null : (
            <Icon
              color={iconColor}
              glyph={glyph}
              size={size === "compact" ? icon.compact : icon.default}
            />
          )}
          <ButtonLabel
            size={size}
            style={labelStyle}
            variant={variant}
            withDisabled={isDisabled}
          >
            {children}
          </ButtonLabel>
        </ButtonFrame>
      )}
    </InteractiveFrame>
  );
}

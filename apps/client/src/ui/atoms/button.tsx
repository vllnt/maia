import { getVariable, styled, Text, useTheme, View } from "@tamagui/core";
import type { ReactNode } from "react";
import type { StyleProp, TextStyle, ViewStyle } from "react-native";

import { icon } from "../theme";

import { Icon } from "./icon";
import type { IconGlyph } from "./icon-glyphs";
import {
  InteractiveFrame,
  type InteractiveFrameProps,
} from "./interactive-frame";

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
  borderRadius: "$md",
  borderWidth: 1,
  flexDirection: "row",
  focusStyle: {
    borderColor: "$focusRing",
  },
  justifyContent: "center",
  name: "MaiaButton",
  pressStyle: { opacity: 0.72 },
  variants: {
    disabledStyle: {
      true: { opacity: 0.52 },
    },
    focusedStyle: {
      true: { borderColor: "$focusRing", borderWidth: 2 },
    },
    pressedStyle: {
      true: { opacity: 0.72 },
    },
    size: {
      compact: {
        gap: "$space1",
        minHeight: "$controlCompact",
        paddingHorizontal: "$space2",
      },
      default: {
        gap: "$space2",
        minHeight: "$controlDefault",
        paddingHorizontal: "$space3",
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
        hoverStyle: { backgroundColor: "$accent" },
      },
      primary: {
        backgroundColor: "$primary",
        borderColor: "$primary",
      },
      secondary: {
        backgroundColor: "$secondary",
        borderColor: "$border",
      },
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
        fontSize: "$caption",
        lineHeight: 16,
      },
      default: {
        fontSize: "$bodySmall",
        lineHeight: 20,
      },
    },
    variant: {
      danger: { color: "$destructiveForeground" },
      ghost: { color: "$foreground" },
      primary: { color: "$primaryForeground" },
      secondary: { color: "$secondaryForeground" },
    },
  } as const,
});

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
    variant === "danger"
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
      style={style}
    >
      {({ focused, pressed }) => (
        <ButtonFrame
          disabledStyle={isDisabled}
          focusedStyle={focused}
          pressedStyle={pressed}
          size={size}
          variant={variant}
        >
          {glyph === undefined ? null : (
            <Icon
              color={iconColor}
              glyph={glyph}
              size={size === "compact" ? icon.compact : icon.default}
            />
          )}
          <ButtonLabel size={size} style={labelStyle} variant={variant}>
            {children}
          </ButtonLabel>
        </ButtonFrame>
      )}
    </InteractiveFrame>
  );
}

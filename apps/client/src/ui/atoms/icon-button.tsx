import { styled, View } from "@tamagui/core";
import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";

import { InteractiveFrame } from "./interactive-frame";

export type IconButtonProps = {
  children: ReactNode;
  disabled?: boolean;
  label: string;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
};

const IconButtonFrame = styled(View, {
  alignItems: "center",
  borderColor: "transparent",
  borderRadius: "$md",
  borderWidth: 1,
  focusStyle: {
    borderColor: "$focusRing",
  },
  justifyContent: "center",
  minHeight: "$controlCompact",
  minWidth: "$controlCompact",
  name: "MaiaIconButton",
  pressStyle: { opacity: 0.7 },
  variants: {
    disabledStyle: {
      true: { opacity: 0.38 },
    },
    focusedStyle: {
      true: { borderColor: "$focusRing", borderWidth: 2 },
    },
    pressedStyle: {
      true: { opacity: 0.7 },
    },
  } as const,
});

export function IconButton({
  children,
  disabled = false,
  label,
  onPress,
  style,
}: IconButtonProps) {
  return (
    <InteractiveFrame
      disabled={disabled}
      label={label}
      onPress={onPress}
      style={style}
    >
      {({ focused, pressed }) => (
        <IconButtonFrame
          disabledStyle={disabled}
          focusedStyle={focused}
          pressedStyle={pressed}
        >
          {children}
        </IconButtonFrame>
      )}
    </InteractiveFrame>
  );
}

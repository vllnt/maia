import { View } from "@tamagui/core";
import type { ReactNode } from "react";

import { semanticLabelProps } from "../../../ui/atoms";
import { ScopedModal } from "../../../ui/molecules";
import { elevation } from "../../../ui/theme";

/** A dialog over a scrim; Escape closes it through the keymap. */
export function OverlayFrame({
  children,
  label,
  onClose,
  width = 560,
}: {
  readonly children: ReactNode;
  readonly label: string;
  readonly onClose: () => void;
  readonly width?: number;
}) {
  return (
    <ScopedModal
      animationType="none"
      onRequestClose={onClose}
      transparent
      visible
    >
      <View
        alignItems="center"
        backgroundColor="$overlayScrim"
        flex={1}
        padding="$space4"
        paddingTop="$space12"
      >
        <View
          {...semanticLabelProps(label)}
          aria-modal
          backgroundColor="$card"
          borderColor="$border"
          borderRadius="$panel"
          borderWidth={1}
          boxShadow={elevation.d3}
          gap="$space3"
          maxHeight="85%"
          maxWidth={width}
          padding="$space4"
          role="dialog"
          width="100%"
        >
          {children}
        </View>
      </View>
    </ScopedModal>
  );
}

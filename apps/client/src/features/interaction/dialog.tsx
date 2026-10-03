import { View } from "@tamagui/core";
import type { ReactNode } from "react";

import {
  Button,
  Heading,
  ScrollSurface,
  semanticLabelProps,
} from "../../ui/atoms";
import { ScopedModal as Modal } from "../../ui/molecules";
import { elevation } from "../../ui/theme";

/** A bounded reading surface, not a new conversation or execution target. */
export function InteractionDialog({
  children,
  onClose,
  visible,
}: {
  readonly children: ReactNode;
  readonly onClose: () => void;
  readonly visible: boolean;
}) {
  return (
    <Modal
      {...semanticLabelProps("Questions")}
      animationType="none"
      onRequestClose={onClose}
      transparent
      visible={visible}
    >
      <View
        alignItems="center"
        backgroundColor="$overlayScrim"
        flex={1}
        padding="$space4"
        paddingTop="$space12"
      >
        <View
          accessibilityViewIsModal
          backgroundColor="$card"
          borderColor="$border"
          borderRadius="$panel"
          borderWidth={1}
          boxShadow={elevation.d3}
          gap="$space3"
          maxHeight="85%"
          maxWidth={760}
          minHeight={0}
          padding="$space4"
          width="100%"
        >
          <View
            alignItems="center"
            flexDirection="row"
            justifyContent="space-between"
          >
            <Heading fontSize="$body" fontWeight="600" level={2}>
              Questions
            </Heading>
            <Button onPress={onClose} variant="ghost">
              Close
            </Button>
          </View>
          <ScrollSurface accessibilityLabel="Question records" flexShrink={1}>
            {children}
          </ScrollSurface>
        </View>
      </View>
    </Modal>
  );
}

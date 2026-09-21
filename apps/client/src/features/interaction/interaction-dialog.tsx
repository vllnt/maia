import { View } from "@tamagui/core";
import type { ReactNode } from "react";

import { Button } from "../../ui/atoms/button";
import { Heading } from "../../ui/atoms/heading";
import { ScrollSurface } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import { ScopedModal as Modal } from "../../ui/molecules/scoped-modal";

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
      {...semanticLabelProps("Recorded questions")}
      animationType="none"
      onRequestClose={onClose}
      transparent
      visible={visible}
    >
      <View
        alignItems="center"
        backgroundColor="$overlayScrim"
        flex={1}
        justifyContent="center"
        padding="$space3"
      >
        <View
          accessibilityViewIsModal
          backgroundColor="$background"
          borderColor="$border"
          borderRadius="$lg"
          borderWidth={1}
          maxHeight="90%"
          maxWidth={760}
          minHeight={0}
          width="100%"
        >
          <View
            alignItems="center"
            borderBottomColor="$border"
            borderBottomWidth={1}
            flexDirection="row"
            justifyContent="space-between"
            padding="$space3"
          >
            <Heading level={2}>Recorded questions</Heading>
            <Button onPress={onClose} variant="ghost">
              Close questions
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

import { Text, View } from "@tamagui/core";

import { Button } from "../../../ui/atoms";

import { OverlayFrame } from "./overlay-frame";

/** A destructive action shows its exact target before it runs. */
export function ConfirmAction({
  action,
  detail,
  onCancel,
  onConfirm,
  title = action,
}: {
  readonly action: string;
  readonly detail: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  /** The dialog's question; the action's label by default. */
  readonly title?: string;
}) {
  return (
    <OverlayFrame label={title} onClose={onCancel} width={440}>
      <Text color="$foreground" fontSize="$body" fontWeight="600">
        {title}
      </Text>
      <Text color="$mutedForeground" fontSize="$bodySmall" userSelect="text">
        {detail}
      </Text>
      <View flexDirection="row" gap="$space2" justifyContent="flex-end">
        <Button onPress={onCancel} variant="ghost">
          Cancel
        </Button>
        <Button onPress={onConfirm} variant="danger">
          {action}
        </Button>
      </View>
    </OverlayFrame>
  );
}

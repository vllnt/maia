import { COMMANDS, type CompiledKeymap } from "@maiaos/client-core/commands";
import { Text, View } from "@tamagui/core";

import { Button, ScrollSurface } from "../../../ui/atoms";

import { chordLabel } from "./chord-label";
import { OverlayFrame } from "./overlay-frame";

export function ShortcutHelp({
  keymap,
  mac,
  onClose,
}: {
  readonly keymap: CompiledKeymap;
  readonly mac: boolean;
  readonly onClose: () => void;
}) {
  return (
    <OverlayFrame label="Keyboard shortcuts" onClose={onClose}>
      <Text color="$foreground" fontSize="$body" fontWeight="600">
        Keyboard shortcuts
      </Text>
      <ScrollSurface accessibilityLabel="Shortcut list">
        {COMMANDS.map((command) => (
          <View
            alignItems="center"
            flexDirection="row"
            gap="$space2"
            key={command.id}
            paddingVertical="$space1"
          >
            <Text color="$foreground" flex={1} fontSize="$bodySmall">
              {command.unavailable === undefined
                ? command.title
                : `${command.title} (not on this Node)`}
            </Text>
            <Text
              color="$mutedForeground"
              fontFamily="$mono"
              fontSize="$caption"
            >
              {(keymap.chords.get(command.id) ?? [])
                .map((chord) => chordLabel(chord, mac))
                .join("  ")}
            </Text>
          </View>
        ))}
      </ScrollSurface>
      <Button onPress={onClose} variant="ghost">
        Close
      </Button>
    </OverlayFrame>
  );
}

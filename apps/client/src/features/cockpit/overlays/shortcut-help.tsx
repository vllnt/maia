import { COMMANDS, type CompiledKeymap } from "@maiaos/client-core/commands";
import { Text, View } from "@tamagui/core";

import { Button, ScrollSurface } from "../../../ui/atoms";

import { chordLabel } from "./chord-label";
import { OverlayFrame } from "./overlay-frame";

/** Every command with its keys, one per line. */
export function ShortcutList({
  keymap,
  mac,
}: {
  readonly keymap: CompiledKeymap;
  readonly mac: boolean;
}) {
  return COMMANDS.filter((command) => command.unavailable === undefined).map(
    (command) => (
      <View
        alignItems="center"
        flexDirection="row"
        gap="$space2"
        key={command.id}
        paddingVertical="$space1"
      >
        <Text color="$foreground" flex={1} fontSize="$control">
          {command.title}
        </Text>
        <Text color="$mutedForeground" fontFamily="$mono" fontSize="$meta">
          {(keymap.chords.get(command.id) ?? [])
            .map((chord) => chordLabel(chord, mac))
            .join("  ")}
        </Text>
      </View>
    ),
  );
}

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
        <ShortcutList keymap={keymap} mac={mac} />
      </ScrollSurface>
      <Button onPress={onClose} variant="ghost">
        Close
      </Button>
    </OverlayFrame>
  );
}

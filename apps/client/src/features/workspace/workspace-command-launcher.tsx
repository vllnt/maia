import { type Dispatch, useEffect, useMemo, useRef, useState } from "react";

import { Text, View } from "@tamagui/core";
import { Search } from "lucide-react-native";
import { StyleSheet, type TextInput as NativeTextInput } from "react-native";

import { InteractiveFrame } from "../../ui/atoms/interactive-frame";
import { Keycap } from "../../ui/atoms/keycap";
import { ScrollSurface as ScrollView } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import { TextField as TextInput } from "../../ui/atoms/text-field";
import {
  type ColorTokens,
  elevation,
  radius,
  space,
  type as typeTokens,
} from "../../ui/tokens";

import {
  maximumCommandQueryLength,
  searchWorkspaceCommands,
  type WorkspaceCommand,
  workspaceCommands,
} from "./workspace-command-registry";
import type { WorkspaceAction, WorkspaceState } from "./workspace-model";

export type WorkspaceCommandLauncherProps = {
  colors: ColorTokens;
  dispatch: Dispatch<WorkspaceAction>;
  onRequestClose: () => void;
  state: WorkspaceState;
};

export function WorkspaceCommandLauncher(props: WorkspaceCommandLauncherProps) {
  const { colors, onRequestClose } = props;
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const commands = useMemo(
    () => searchWorkspaceCommands(workspaceCommands, query),
    [query],
  );
  const execute = (command: WorkspaceCommand) => {
    executeCommand(command, props);
  };
  return (
    <View
      {...semanticLabelProps("Command launcher")}
      accessibilityViewIsModal
      role="dialog"
      style={styles.overlay}
    >
      <InteractiveFrame
        label="Close command launcher"
        onPress={onRequestClose}
        style={styles.backdrop}
      >
        {() => null}
      </InteractiveFrame>
      <View style={styles.launcher}>
        <CommandSearch
          activeIndex={activeIndex}
          colors={colors}
          commands={commands}
          onActiveIndexChange={setActiveIndex}
          onExecute={execute}
          onQueryChange={setQuery}
          onRequestClose={onRequestClose}
          query={query}
          styles={styles}
        />
        <CommandResults
          activeIndex={activeIndex}
          commands={commands}
          onActiveIndexChange={setActiveIndex}
          onExecute={execute}
          styles={styles}
        />
        <CommandFooter styles={styles} />
      </View>
    </View>
  );
}

type CommandInteractionProps = {
  activeIndex: number;
  commands: readonly WorkspaceCommand[];
  onActiveIndexChange: (index: number) => void;
  onExecute: (command: WorkspaceCommand) => void;
  styles: ReturnType<typeof createStyles>;
};

function CommandSearch({
  activeIndex,
  colors,
  commands,
  onActiveIndexChange,
  onExecute,
  onQueryChange,
  onRequestClose,
  query,
  styles,
}: CommandInteractionProps & {
  colors: ColorTokens;
  onQueryChange: (query: string) => void;
  onRequestClose: () => void;
  query: string;
}) {
  const input = useRef<NativeTextInput>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  return (
    <View style={styles.searchRow}>
      <Search color={colors.mutedForeground} size={18} />
      <TextInput
        accessibilityLabel="Search commands"
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={maximumCommandQueryLength}
        onChangeText={(value) => {
          onQueryChange(value);
          onActiveIndexChange(0);
        }}
        onKeyPress={(event) => {
          handleCommandKey({
            activeIndex,
            commands,
            key: event.nativeEvent.key,
            onActiveIndexChange,
            onExecute,
            onRequestClose,
          });
        }}
        placeholder="Search commands…"
        placeholderTextColor={colors.mutedForeground}
        ref={input}
        style={styles.input}
        value={query}
      />
      <Keycap>⌘ K</Keycap>
    </View>
  );
}

function CommandResults({
  activeIndex,
  commands,
  onActiveIndexChange,
  onExecute,
  styles,
}: CommandInteractionProps) {
  if (commands.length === 0) {
    return <EmptyCommandResults styles={styles} />;
  }
  return (
    <ScrollView
      accessibilityLabel="Command results"
      keyboardShouldPersistTaps="handled"
      style={styles.results}
    >
      {commands.map((command, index) => (
        <CommandResult
          active={index === activeIndex}
          command={command}
          key={command.id}
          onActive={() => {
            onActiveIndexChange(index);
          }}
          onExecute={onExecute}
          styles={styles}
        />
      ))}
    </ScrollView>
  );
}

function CommandResult({
  active,
  command,
  onActive,
  onExecute,
  styles,
}: {
  active: boolean;
  command: WorkspaceCommand;
  onActive: () => void;
  onExecute: (command: WorkspaceCommand) => void;
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <InteractiveFrame
      label={command.label}
      onFocus={onActive}
      onHoverIn={onActive}
      onPress={() => {
        onExecute(command);
      }}
      style={({ pressed }) => [
        styles.command,
        active && styles.commandActive,
        pressed && styles.commandPressed,
      ]}
    >
      {() => (
        <>
          <View style={styles.commandCopy}>
            <Text style={styles.commandLabel}>{command.label}</Text>
            <Text numberOfLines={1} style={styles.commandDetail}>
              {command.detail}
            </Text>
          </View>
          <Text style={styles.commandGroup}>{command.group}</Text>
        </>
      )}
    </InteractiveFrame>
  );
}

function EmptyCommandResults({
  styles,
}: {
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>No matching command</Text>
      <Text style={styles.emptyDetail}>
        Try a terminal, pane, diff, or agent.
      </Text>
    </View>
  );
}

function CommandFooter({
  styles,
}: {
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <View style={styles.footer}>
      <Text style={styles.footerText}>↑↓ Navigate</Text>
      <View style={styles.footerAction}>
        <Keycap>↵</Keycap>
        <Text style={styles.footerText}>Run</Text>
      </View>
      <View style={styles.footerAction}>
        <Keycap>esc</Keycap>
        <Text style={styles.footerText}>Close</Text>
      </View>
    </View>
  );
}

function handleCommandKey(input: {
  activeIndex: number;
  commands: readonly WorkspaceCommand[];
  key: string;
  onActiveIndexChange: (index: number) => void;
  onExecute: (command: WorkspaceCommand) => void;
  onRequestClose: () => void;
}) {
  if (input.key === "Escape") input.onRequestClose();
  const delta =
    input.key === "ArrowDown" ? 1 : input.key === "ArrowUp" ? -1 : 0;
  if (delta !== 0) {
    input.onActiveIndexChange(
      nextCommandIndex(input.activeIndex, delta, input.commands.length),
    );
  }
  if (input.key === "Enter") {
    const command = input.commands[input.activeIndex];
    if (command !== undefined) input.onExecute(command);
  }
}

function executeCommand(
  command: WorkspaceCommand,
  props: WorkspaceCommandLauncherProps,
) {
  props.dispatch(command.createAction(props.state));
  props.onRequestClose();
}

function nextCommandIndex(current: number, delta: number, length: number) {
  return length === 0 ? 0 : (current + delta + length) % length;
}

const styleCache = new WeakMap<
  ColorTokens,
  ReturnType<typeof createUncachedStyles>
>();
const absoluteFill = {
  bottom: 0,
  left: 0,
  position: "absolute" as const,
  right: 0,
  top: 0,
};

function createStyles(colors: ColorTokens) {
  const cached = styleCache.get(colors);
  if (cached !== undefined) return cached;
  const styles = createUncachedStyles(colors);
  styleCache.set(colors, styles);
  return styles;
}

function createUncachedStyles(colors: ColorTokens) {
  return {
    ...createCommandStyles(colors),
    ...createLauncherStyles(colors),
    ...createSearchStyles(colors),
  };
}

function createCommandStyles(colors: ColorTokens) {
  return StyleSheet.create({
    command: {
      alignItems: "center",
      borderRadius: radius.md,
      flexDirection: "row",
      gap: space.space3,
      minHeight: 58,
      paddingHorizontal: space.space3,
      paddingVertical: space.space2,
    },
    commandActive: { backgroundColor: colors.muted },
    commandCopy: { flex: 1, minWidth: 0 },
    commandDetail: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 16,
    },
    commandGroup: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: 10,
      fontWeight: "700",
      letterSpacing: 0.5,
      textTransform: "uppercase",
    },
    commandLabel: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      fontWeight: "600",
      lineHeight: 20,
    },
    commandPressed: { opacity: 0.7 },
    results: { maxHeight: 420, padding: space.space2 },
  });
}

function createLauncherStyles(colors: ColorTokens) {
  return StyleSheet.create({
    backdrop: {
      ...absoluteFill,
      backgroundColor: colors.overlayScrim,
    },
    empty: { alignItems: "center", gap: space.space1, padding: space.space8 },
    emptyDetail: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
    },
    emptyTitle: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      fontWeight: "600",
    },
    launcher: {
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderRadius: radius.lg,
      borderWidth: 1,
      boxShadow: elevation.overlay,
      maxHeight: 520,
      maxWidth: 680,
      overflow: "hidden",
      width: "90%",
    },
    overlay: {
      ...absoluteFill,
      alignItems: "center",
      justifyContent: "flex-start",
      paddingTop: 96,
      zIndex: 100,
    },
  });
}

function createSearchStyles(colors: ColorTokens) {
  return StyleSheet.create({
    footer: {
      alignItems: "center",
      borderTopColor: colors.border,
      borderTopWidth: 1,
      flexDirection: "row",
      gap: space.space3,
      justifyContent: "flex-end",
      minHeight: 40,
      paddingHorizontal: space.space3,
    },
    footerAction: { alignItems: "center", flexDirection: "row", gap: 4 },
    footerText: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: 10,
    },
    input: {
      color: colors.foreground,
      flex: 1,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.body,
      minHeight: 52,
    },
    searchRow: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: space.space2,
      paddingHorizontal: space.space3,
    },
  });
}

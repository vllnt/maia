import { useState } from "react";

import type { PortfolioIndex } from "@maiaos/client-core/cockpit";
import type { AppRoute } from "@maiaos/client-core/navigation";
import { getVariable, Text, useTheme, View } from "@tamagui/core";
import { StyleSheet } from "react-native";

import {
  Icon,
  type IconGlyph,
  InteractiveFrame,
  ScrollSurface,
  semanticLabelProps,
} from "../../../ui/atoms";
import { ScopedModal } from "../../../ui/molecules";
import { controlSize, elevation, icon, space } from "../../../ui/theme";
import { useDensity } from "../../shell";

import {
  ALL_WORKSPACES,
  type Scope,
  type ScopeChoice,
  scopeChoices,
  scopeKeyOf,
} from "./model";

function Avatar({
  glyph,
  initial,
}: {
  readonly glyph?: IconGlyph;
  readonly initial: string;
}) {
  const theme = useTheme();
  return (
    <View
      alignItems="center"
      backgroundColor="$muted"
      borderRadius="$label"
      height="$controlCompact"
      justifyContent="center"
      width="$controlCompact"
    >
      {glyph === undefined ? (
        <Text color="$foreground" fontSize="$subhead" fontWeight="600">
          {initial}
        </Text>
      ) : (
        <Icon
          color={getVariable(theme.foreground)}
          glyph={glyph}
          size={icon.compact}
        />
      )}
    </View>
  );
}

function ChoiceRow({
  choice,
  current,
  onChoose,
}: {
  readonly choice: ScopeChoice;
  readonly current: boolean;
  readonly onChoose: () => void;
}) {
  return (
    <InteractiveFrame
      label={choice.label}
      onPress={onChoose}
      role="menuitem"
      selected={current}
    >
      {({ focused, hovered }) => (
        <View
          alignItems="center"
          backgroundColor={hovered || current ? "$hover" : "transparent"}
          borderColor={focused ? "$focusRing" : "transparent"}
          borderRadius="$control"
          borderWidth={2}
          flexDirection="row"
          gap="$space3"
          minHeight="$controlDefault"
          paddingHorizontal="$space2"
        >
          <Avatar
            {...(choice.glyph === undefined ? {} : { glyph: choice.glyph })}
            initial={choice.label.charAt(0).toUpperCase()}
          />
          <Text
            color="$foreground"
            flex={1}
            fontSize="$control"
            fontWeight={current ? "600" : "500"}
            numberOfLines={1}
          >
            {choice.label}
          </Text>
        </View>
      )}
    </InteractiveFrame>
  );
}

function Menu({
  choices,
  current,
  onChoose,
  onClose,
}: {
  readonly choices: readonly ScopeChoice[];
  readonly current: string;
  readonly onChoose: (route: AppRoute) => void;
  readonly onClose: () => void;
}) {
  return (
    <ScopedModal
      {...semanticLabelProps("Switch Workspace")}
      animationType="none"
      onRequestClose={onClose}
      transparent
    >
      <View flex={1}>
        <InteractiveFrame
          label="Close"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        >
          {() => <View flex={1} />}
        </InteractiveFrame>
        <View
          backgroundColor="$card"
          borderColor="$border"
          borderRadius="$control"
          borderWidth={1}
          boxShadow={elevation.d2}
          left="$space6"
          maxHeight="70%"
          padding="$space2"
          position="absolute"
          role="menu"
          top={space.space6 + controlSize.default + space.space2}
          width={280}
        >
          <ScrollSurface>
            {choices.map((choice) => (
              <ChoiceRow
                choice={choice}
                current={choice.key === current}
                key={choice.key}
                onChoose={() => {
                  onClose();
                  onChoose(choice.route);
                }}
              />
            ))}
          </ScrollSurface>
        </View>
      </View>
    </ScopedModal>
  );
}

function Pill({
  compact,
  focused,
  hovered,
  label,
  showAll,
}: {
  readonly compact: boolean;
  readonly focused: boolean;
  readonly hovered: boolean;
  readonly label: string;
  readonly showAll: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      alignItems="center"
      backgroundColor={hovered ? "$hover" : "$card"}
      borderColor={focused ? "$focusRing" : "$border"}
      borderRadius="$control"
      borderWidth={focused ? 2 : 1}
      boxShadow={elevation.d1}
      flexDirection="row"
      gap={compact ? "$space1" : "$space3"}
      height="$controlDefault"
      minWidth={0}
      paddingLeft="$space1"
      paddingRight={compact ? "$space2" : "$space3"}
    >
      <Avatar
        {...(showAll ? { glyph: "layers" as const } : {})}
        initial={label.charAt(0).toUpperCase()}
      />
      {/* A phone names a chosen Workspace; the layers icon says "all". */}
      {compact && showAll ? undefined : (
        <Text
          color="$foreground"
          flexShrink={1}
          fontSize={compact ? "$control" : "$body"}
          fontWeight="600"
          numberOfLines={1}
        >
          {label}
        </Text>
      )}
      <Icon
        color={getVariable(theme.mutedForeground)}
        glyph="chevronDown"
        size={icon.compact}
      />
    </View>
  );
}

/**
 * The scope pill: the current Workspace, or every Workspace, with a menu
 * that moves between them by route.
 */
export function ScopeSwitcher({
  index,
  onChoose,
  scope,
}: {
  readonly index?: PortfolioIndex;
  readonly onChoose: (route: AppRoute) => void;
  readonly scope: Scope;
}) {
  const compact = useDensity() === "compact";
  const [open, setOpen] = useState(false);
  const current = scopeKeyOf(scope);
  const choices = scopeChoices(index);
  const label =
    choices.find((choice) => choice.key === current)?.label ?? ALL_WORKSPACES;
  return (
    <>
      {/* The pill gives way to the page title, truncating its name. */}
      <View flexShrink={1} minWidth={0}>
        <InteractiveFrame
          label={`Workspace: ${label}. Switch`}
          onPress={() => {
            setOpen(true);
          }}
        >
          {({ focused, hovered }) => (
            <Pill
              compact={compact}
              focused={focused}
              hovered={hovered}
              label={label}
              showAll={current === "all"}
            />
          )}
        </InteractiveFrame>
      </View>
      {open ? (
        <Menu
          choices={choices}
          current={current}
          onChoose={(route) => {
            onChoose(route);
          }}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : undefined}
    </>
  );
}

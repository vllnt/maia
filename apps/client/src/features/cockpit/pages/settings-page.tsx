import { useMemo } from "react";

import { compileKeymap, defaultKeymap } from "@maiaos/client-core/commands";
import type { AppRoute, SettingsSection } from "@maiaos/client-core/navigation";
import { Text, View } from "@tamagui/core";
import { useLocalSearchParams } from "expo-router";

import { platformKeyboard } from "../../../platform";
import { Button, Heading } from "../../../ui/atoms";
import { ListRow } from "../../../ui/molecules";
import { SplitTemplate, useDensity } from "../../shell";
import { CockpitPage } from "../frame";
import { nodeHealth } from "../onboarding";
import { ShortcutList } from "../overlays";
import { useCockpitContext, usePageKeys } from "../provider";

const SETTINGS: AppRoute = { name: "settings" };
const NO_IDS: readonly string[] = [];

type Section = SettingsSection;

const SECTIONS: readonly { readonly id: Section; readonly title: string }[] = [
  { id: "node", title: "Node" },
  { id: "keyboard", title: "Keyboard" },
  { id: "voice", title: "Voice" },
];

const sectionOf = (value: unknown): Section | undefined =>
  SECTIONS.find((section) => section.id === value)?.id;

function NodeSection() {
  const { navigation, nodes } = useCockpitContext();
  const local = nodes.find((node) => node.kind === "local");
  const status = nodeHealth(local?.health ?? "connecting");
  return (
    <View gap="$space3">
      <Text color="$foreground" fontSize="$body">
        {status.label}
      </Text>
      <View flexDirection="row" gap="$space2">
        <Button
          onPress={() => {
            navigation.go({ name: "start" });
          }}
          variant="secondary"
        >
          Accounts and import
        </Button>
      </View>
    </View>
  );
}

function VoiceSection() {
  const { navigation } = useCockpitContext();
  return (
    <View alignItems="flex-start" gap="$space3">
      <Button
        onPress={() => {
          navigation.go({ name: "voice" });
        }}
        variant="primary"
      >
        Start voice
      </Button>
    </View>
  );
}

function SectionBody({ section }: { readonly section: Section }) {
  const keymap = useMemo(() => compileKeymap(defaultKeymap()), []);
  if (section === "keyboard")
    return <ShortcutList keymap={keymap} mac={platformKeyboard.mac} />;
  if (section === "voice") return <VoiceSection />;
  return <NodeSection />;
}

/** `/settings?section=`: Node, keyboard and voice, one section at a time. */
export function SettingsPage() {
  const { navigation } = useCockpitContext();
  const { section: raw } = useLocalSearchParams<{ section?: string }>();
  const chosen = sectionOf(raw);
  const compact = useDensity() === "compact";
  const section = chosen ?? (compact ? undefined : "node");
  const title = SECTIONS.find((item) => item.id === section)?.title;
  // A chosen section is a place of its own; back leads to the list.
  const route = useMemo<AppRoute>(
    () =>
      chosen === undefined ? SETTINGS : { name: "settings", section: chosen },
    [chosen],
  );
  usePageKeys({ ids: NO_IDS, route });
  return (
    <CockpitPage route={route} title="Settings">
      <SplitTemplate
        detail={
          section === undefined ? null : (
            <View gap="$space4">
              <Heading
                color="$foreground"
                fontSize="$heading"
                fontWeight="600"
                level={2}
              >
                {title}
              </Heading>
              <SectionBody section={section} />
            </View>
          )
        }
        list={
          <View gap="$space2">
            {SECTIONS.map((item) => (
              <ListRow
                key={item.id}
                label={item.title}
                onPress={() => {
                  navigation.go({ name: "settings", section: item.id });
                }}
                selected={!compact && item.id === section}
                title={item.title}
              />
            ))}
          </View>
        }
        showDetail={chosen !== undefined}
      />
    </CockpitPage>
  );
}

import { useMemo } from "react";

import { compileKeymap, defaultKeymap } from "@maiaos/client-core/commands";
import type { AppRoute } from "@maiaos/client-core/navigation";
import { Text, View } from "@tamagui/core";
import { router, useLocalSearchParams } from "expo-router";

import { platformKeyboard } from "../../../platform";
import { Button, Heading } from "../../../ui/atoms";
import { ListRow } from "../../../ui/molecules";
import { nodeStatusIndicatorModel, useNodeStatus } from "../../node-status";
import { SplitTemplate, useDensity } from "../../shell";
import { CockpitPage } from "../frame";
import { ShortcutList } from "../overlays";
import { useCockpitContext, usePageKeys } from "../provider";

const SETTINGS: AppRoute = { name: "settings" };
const NO_IDS: readonly string[] = [];

type Section = "keyboard" | "node" | "voice";

const SECTIONS: readonly { readonly id: Section; readonly title: string }[] = [
  { id: "node", title: "This Node" },
  { id: "keyboard", title: "Keyboard" },
  { id: "voice", title: "Voice" },
];

const sectionOf = (value: unknown): Section | undefined =>
  SECTIONS.find((section) => section.id === value)?.id;

function NodeSection() {
  const { navigation } = useCockpitContext();
  const status = nodeStatusIndicatorModel(useNodeStatus());
  return (
    <View gap="$space3">
      <Text color="$foreground" fontSize="$body">
        {status.detail === ""
          ? status.label
          : `${status.label} · ${status.detail}`}
      </Text>
      <View flexDirection="row" gap="$space2">
        <Button
          onPress={() => {
            navigation.go({ name: "nodes" });
          }}
          variant="primary"
        >
          All Nodes
        </Button>
        <Button
          onPress={() => {
            navigation.go({ name: "start" });
          }}
          variant="secondary"
        >
          Get started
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
  const { section: raw } = useLocalSearchParams<{ section?: string }>();
  const chosen = sectionOf(raw);
  const compact = useDensity() === "compact";
  const section = chosen ?? (compact ? undefined : "node");
  usePageKeys({ ids: NO_IDS, route: SETTINGS });
  const title = SECTIONS.find((item) => item.id === section)?.title;
  return (
    <CockpitPage route={SETTINGS} title="Settings">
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
                  router.push({
                    params: { section: item.id },
                    pathname: "/settings",
                  });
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

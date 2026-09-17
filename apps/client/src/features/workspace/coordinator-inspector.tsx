import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { styled, Text, View } from "@tamagui/core";

import { Button } from "../../ui/atoms/button";
import { ScrollSurface } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";

import {
  COORDINATOR_ABSENT_LABEL,
  coordinatorResourceLabel,
} from "./coordinator-copy";
import type { InspectorTabId } from "./coordinator-layout-model";
import { DemoAutomations } from "./demo-automations";
import {
  type DemoAutomationsAction,
  type DemoAutomationsState,
  demoScopeKey,
} from "./demo-automations-model";
import { workspaceSidebarPolicy } from "./workspace-shell-model";

const InspectorFrame = styled(View, {
  backgroundColor: "$background",
  borderLeftColor: "$border",
  borderLeftWidth: 1,
  flexGrow: 0,
  flexShrink: 0,
  minHeight: 0,
  name: "CoordinatorInspector",
  padding: "$space3",
});

const TabRow = styled(View, {
  borderBottomColor: "$border",
  borderBottomWidth: 1,
  flexDirection: "row",
  gap: "$space3",
  name: "CoordinatorInspectorTabs",
  paddingBottom: "$space2",
});

const Title = styled(Text, {
  color: "$foreground",
  fontFamily: "$body",
  fontSize: "$h6",
  fontWeight: "600",
  name: "CoordinatorInspectorTitle",
});

const Meta = styled(Text, {
  color: "$mutedForeground",
  fontFamily: "$body",
  fontSize: "$caption",
  name: "CoordinatorInspectorMeta",
});

function InspectorTab({
  current,
  label,
  onPress,
}: {
  readonly current: boolean;
  readonly label: InspectorTabId;
  readonly onPress: () => void;
}) {
  const title = label === "project" ? "Project" : "Workspace";
  return (
    <Button
      accessibilityLabel={`${title} details${current ? ", current view" : ""}`}
      labelStyle={{ textDecorationLine: current ? "underline" : "none" }}
      onPress={onPress}
      size="compact"
      variant="ghost"
    >
      {title}
    </Button>
  );
}

function InspectorBody({
  scope,
  tab,
}: {
  readonly scope?: WorkspaceScope;
  readonly tab: InspectorTabId;
}) {
  const focus = scope?.context.systemPromptInput.focus;
  const members = scope?.context.systemPromptInput.members ?? [];
  const member = members.find(
    (item) =>
      item.projectId === focus?.projectId &&
      item.repositoryId === focus.repositoryId,
  );
  if (tab === "project") {
    const title = focus
      ? coordinatorResourceLabel(focus.repositoryId)
      : COORDINATOR_ABSENT_LABEL;
    return (
      <View gap="$space2" paddingTop="$space4">
        <Title>{title}</Title>
        {focus === undefined ? (
          <Meta>
            Project details require an active Workspace from Maia Node.
          </Meta>
        ) : (
          <Meta>{coordinatorResourceLabel(focus.projectId)}</Meta>
        )}
        {member === undefined ? undefined : (
          <View gap="$space2">
            <Meta>Project revision: {member.projectRevision}</Meta>
            <Meta>Repository revision: {member.repositoryRevision}</Meta>
          </View>
        )}
      </View>
    );
  }
  const name = scope?.workspace.name ?? COORDINATOR_ABSENT_LABEL;
  return (
    <View gap="$space2" paddingTop="$space4">
      <Title>{name}</Title>
      {scope === undefined ? (
        <Meta>
          Workspace details are unavailable until Maia Node supplies an active
          context.
        </Meta>
      ) : (
        <View gap="$space2">
          <Meta>{coordinatorResourceLabel(scope.workspace.id)}</Meta>
          <Meta>Workspace revision: {scope.context.workspaceRevision}</Meta>
          <Meta>Context revision: {scope.context.contextRevision}</Meta>
          <Meta>Members: {members.length}</Meta>
          {members.map((item) => (
            <View gap="$space1" key={`${item.projectId}/${item.repositoryId}`}>
              <Meta>{coordinatorResourceLabel(item.projectId)}</Meta>
              <Meta>{coordinatorResourceLabel(item.repositoryId)}</Meta>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

type InspectorSection = "automations" | "details";
function SectionTabs({
  onSelect,
  section,
}: {
  readonly onSelect: (section: InspectorSection) => void;
  readonly section: InspectorSection;
}) {
  return (
    <View flexDirection="row" gap="$space2" paddingTop="$space3">
      {(["details", "automations"] as const).map((item) => (
        <Button
          accessibilityLabel={`${item === "details" ? "Details" : "Automations"}${section === item ? ", current view" : ""}`}
          key={item}
          labelStyle={{
            textDecorationLine: section === item ? "underline" : "none",
          }}
          onPress={() => {
            onSelect(item);
          }}
          size="compact"
          variant="ghost"
        >
          {item === "details" ? "Details" : "Automations"}
        </Button>
      ))}
    </View>
  );
}

function AutomationScopeTitle({
  scope,
  tab,
}: {
  readonly scope?: WorkspaceScope;
  readonly tab: InspectorTabId;
}) {
  const focus = scope?.context.systemPromptInput.focus;
  return (
    <>
      <Title>
        {tab === "workspace"
          ? (scope?.workspace.name ?? COORDINATOR_ABSENT_LABEL)
          : focus
            ? coordinatorResourceLabel(focus.repositoryId)
            : COORDINATOR_ABSENT_LABEL}
      </Title>
      {tab === "project" && focus ? (
        <Meta>{coordinatorResourceLabel(focus.projectId)}</Meta>
      ) : undefined}
    </>
  );
}

export function CoordinatorInspector({
  automations,
  dispatchAutomations,
  onSelectSection,
  onSelectTab,
  scope,
  section,
  tab,
  width = workspaceSidebarPolicy.right.defaultWidth,
}: {
  readonly automations: DemoAutomationsState;
  readonly dispatchAutomations: (action: DemoAutomationsAction) => void;
  readonly onSelectSection: (section: InspectorSection) => void;
  readonly onSelectTab: (tab: InspectorTabId) => void;
  readonly scope?: WorkspaceScope;
  readonly section: InspectorSection;
  readonly tab: InspectorTabId;
  readonly width?: number;
}) {
  return (
    <InspectorFrame
      {...semanticLabelProps("Coordinator inspector")}
      flex={1}
      role="complementary"
      style={{ maxWidth: width, minWidth: width, width }}
    >
      <TabRow>
        <InspectorTab
          current={tab === "project"}
          label="project"
          onPress={() => {
            onSelectTab("project");
          }}
        />
        <InspectorTab
          current={tab === "workspace"}
          label="workspace"
          onPress={() => {
            onSelectTab("workspace");
          }}
        />
      </TabRow>
      <ScrollSurface flexGrow={1}>
        <SectionTabs onSelect={onSelectSection} section={section} />
        {section === "details" ? (
          <InspectorBody scope={scope} tab={tab} />
        ) : (
          <View gap="$space2" paddingTop="$space3">
            <AutomationScopeTitle scope={scope} tab={tab} />
            <DemoAutomations
              dispatch={dispatchAutomations}
              scopeKey={demoScopeKey(scope, tab)}
              state={automations}
            />
          </View>
        )}
      </ScrollSurface>
    </InspectorFrame>
  );
}

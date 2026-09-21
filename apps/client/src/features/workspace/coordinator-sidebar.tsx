import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { styled, Text, View } from "@tamagui/core";

import { InteractiveFrame } from "../../ui/atoms/interactive-frame";
import { ScrollSurface } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import { nodeStatusIndicatorModel } from "../node-status/node-status-model";
import { useNodeStatus } from "../node-status/use-node-status";

import {
  COORDINATOR_ABSENT_LABEL,
  coordinatorResourceLabel,
} from "./coordinator-copy";
import { PortfolioBrowser } from "./portfolio-browser";
import { workspaceSidebarPolicy } from "./workspace-shell-model";

const SidebarFrame = styled(View, {
  backgroundColor: "$sidebar",
  borderRightColor: "$border",
  borderRightWidth: 1,
  flexGrow: 0,
  flexShrink: 0,
  gap: "$space3",
  minHeight: 0,
  name: "CoordinatorSidebar",
  paddingHorizontal: "$space2",
  paddingVertical: "$space3",
});

const Brand = styled(Text, {
  color: "$foreground",
  fontFamily: "$body",
  fontSize: "$body",
  fontWeight: "600",
  name: "CoordinatorSidebarBrand",
  paddingHorizontal: "$space2",
});

const SectionLabel = styled(Text, {
  color: "$mutedForeground",
  fontFamily: "$body",
  fontSize: "$caption",
  name: "CoordinatorSidebarSection",
  paddingHorizontal: "$space2",
  paddingTop: "$space3",
});

const RowTitle = styled(Text, {
  color: "$foreground",
  fontFamily: "$body",
  fontSize: "$bodySmall",
  fontWeight: "500",
  name: "CoordinatorSidebarTitle",
});

const RowDetail = styled(Text, {
  color: "$mutedForeground",
  fontFamily: "$body",
  fontSize: "$caption",
  name: "CoordinatorSidebarDetail",
});

const NavItem = styled(View, {
  borderRadius: "$md",
  name: "CoordinatorSidebarItem",
  paddingHorizontal: "$space2",
  paddingVertical: "$space2",
  variants: {
    current: {
      true: { backgroundColor: "$accent" },
    },
  },
});

const Footer = styled(View, {
  flexDirection: "row",
  gap: "$space2",
  name: "CoordinatorSidebarFooter",
  paddingHorizontal: "$space2",
  paddingTop: "$space2",
});

const StatusDot = styled(View, {
  borderRadius: "$full",
  height: 8,
  name: "CoordinatorSidebarStatusDot",
  variants: {
    tone: {
      idle: { backgroundColor: "$mutedForeground" },
      ready: { backgroundColor: "$statusPositiveForeground" },
    },
  },
  width: 8,
});

function EmptyProject({ projectId }: { readonly projectId?: string }) {
  return (
    <NavItem>
      <RowTitle>
        {projectId === undefined
          ? COORDINATOR_ABSENT_LABEL
          : coordinatorResourceLabel(projectId)}
      </RowTitle>
    </NavItem>
  );
}

function NodeStatusFooter() {
  const nodeStatus = nodeStatusIndicatorModel(useNodeStatus());
  return (
    <Footer {...semanticLabelProps(nodeStatus.detail)} role="status">
      <StatusDot tone={nodeStatus.positive ? "ready" : "idle"} />
      <RowTitle>{nodeStatus.label}</RowTitle>
    </Footer>
  );
}

export function CoordinatorSidebar({
  onSelectFocus,
  scope,
  width = workspaceSidebarPolicy.left.defaultWidth,
}: {
  readonly onSelectFocus?: (projectId: string, repositoryId: string) => void;
  readonly scope?: WorkspaceScope;
  readonly width?: number;
}) {
  const focus = scope?.context.systemPromptInput.focus;
  const members = scope?.context.systemPromptInput.members ?? [];
  return (
    <SidebarFrame
      {...semanticLabelProps("Coordinator navigation")}
      flex={1}
      role="navigation"
      style={{ maxWidth: width, minWidth: width, width }}
    >
      <Brand>Maia</Brand>
      <ScrollSurface accessibilityLabel="Projects and workspaces" flexGrow={1}>
        <PortfolioBrowser />
        {scope === undefined ? (
          <SectionLabel>{COORDINATOR_ABSENT_LABEL}</SectionLabel>
        ) : (
          <>
            <SectionLabel>Execution focus</SectionLabel>
            <NavItem current>
              <RowTitle>{scope.workspace.name}</RowTitle>
            </NavItem>
            <SectionLabel>Projects</SectionLabel>
            {members.length === 0 ? (
              <EmptyProject projectId={focus?.projectId} />
            ) : (
              <View>
                {members.map((member) => {
                  const selected =
                    focus?.projectId === member.projectId &&
                    focus.repositoryId === member.repositoryId;
                  const title = coordinatorResourceLabel(member.repositoryId);
                  const detail = coordinatorResourceLabel(member.projectId);
                  return (
                    <InteractiveFrame
                      disabled={onSelectFocus === undefined}
                      key={`${member.projectId}/${member.repositoryId}`}
                      label={`${title}; ${detail}${selected ? ", current focus" : ""}`}
                      onPress={() => {
                        onSelectFocus?.(member.projectId, member.repositoryId);
                      }}
                    >
                      {() => (
                        <NavItem current={selected}>
                          <RowTitle>
                            {selected ? "Current focus" : "Select focus"}
                          </RowTitle>
                          <RowTitle>{title}</RowTitle>
                          <RowDetail>{detail}</RowDetail>
                        </NavItem>
                      )}
                    </InteractiveFrame>
                  );
                })}
              </View>
            )}
          </>
        )}
      </ScrollSurface>
      <NodeStatusFooter />
    </SidebarFrame>
  );
}

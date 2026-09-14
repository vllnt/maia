import { useState } from "react";

import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { styled, Text, View } from "@tamagui/core";
import { Modal } from "react-native";

import { Button } from "../../ui/atoms/button";
import { Heading } from "../../ui/atoms/heading";
import { ScrollSurface } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";

const SwitcherSummary = styled(View, {
  alignItems: "center",
  flexDirection: "row",
  flexGrow: 1,
  flexWrap: "wrap",
  gap: "$space2",
  justifyContent: "flex-end",
  minWidth: 0,
  name: "WorkspaceFocusSwitcherSummary",
});

const SwitcherScrim = styled(View, {
  alignItems: "center",
  backgroundColor: "$overlayScrim",
  bottom: 0,
  justifyContent: "center",
  left: 0,
  padding: "$space4",
  position: "absolute",
  right: 0,
  top: 0,
});

const SwitcherCard = styled(View, {
  backgroundColor: "$surfaceRaised",
  borderColor: "$border",
  borderRadius: "$lg",
  borderWidth: 1,
  gap: "$space3",
  maxHeight: "86%",
  maxWidth: 560,
  name: "WorkspaceFocusSwitcherCard",
  padding: "$space4",
  width: "100%",
});

const SwitcherTitle = styled(Heading, {
  color: "$foreground",
  fontFamily: "$body",
  fontSize: "$h5",
  fontWeight: "700",
  lineHeight: 28,
  name: "WorkspaceFocusSwitcherTitle",
});

const SwitcherDetail = styled(Text, {
  color: "$mutedForeground",
  fontFamily: "$body",
  fontSize: "$bodySmall",
  lineHeight: 20,
  name: "WorkspaceFocusSwitcherDetail",
});

const SwitcherOptions = styled(ScrollSurface, {
  maxHeight: 360,
  name: "WorkspaceFocusSwitcherOptions",
});

const SwitcherOptionsContent = styled(View, {
  gap: "$space2",
  name: "WorkspaceFocusSwitcherOptionsContent",
  paddingVertical: "$space1",
});

const SwitcherActions = styled(View, {
  alignItems: "center",
  flexDirection: "row",
  justifyContent: "flex-end",
  name: "WorkspaceFocusSwitcherActions",
});

type FocusMember =
  WorkspaceScope["context"]["systemPromptInput"]["members"][number];

type WorkspaceFocusSwitcherProps = {
  readonly onSelectFocus: (projectId: string, repositoryId: string) => void;
  readonly scope: WorkspaceScope;
};

const isCurrentFocus = (
  scope: WorkspaceScope,
  member: FocusMember,
): boolean => {
  const focus = scope.context.systemPromptInput.focus;
  return (
    member.projectId === focus.projectId &&
    member.repositoryId === focus.repositoryId
  );
};

export function WorkspaceFocusSwitcher({
  onSelectFocus,
  scope,
}: WorkspaceFocusSwitcherProps) {
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
  };
  const focus = scope.context.systemPromptInput.focus;
  return (
    <SwitcherSummary
      {...semanticLabelProps("Workspace, Project, and repository focus")}
    >
      <Button
        accessibilityLabel={`Change Workspace, Project, and repository focus. Current focus ${focus.projectId} ${focus.repositoryId}`}
        onPress={() => {
          setOpen(true);
        }}
        size="compact"
      >
        Switch focus
      </Button>
      <Modal
        accessibilityLabel="Workspace, Project, and repository switcher"
        animationType="fade"
        onRequestClose={close}
        transparent
        visible={open}
      >
        <SwitcherScrim>
          <SwitcherCard accessibilityViewIsModal role="dialog">
            <SwitcherTitle level={2}>Choose workspace focus</SwitcherTitle>
            <SwitcherDetail>Workspace: {scope.workspace.name}</SwitcherDetail>
            <SwitcherDetail>
              Select one exact Project and repository. Voice restarts only after
              Maia Node accepts the revision-fenced focus.
            </SwitcherDetail>
            <SwitcherOptions accessibilityLabel="Workspace focus choices">
              <SwitcherOptionsContent>
                {scope.context.systemPromptInput.members.map((member) => {
                  const selected = isCurrentFocus(scope, member);
                  return (
                    <Button
                      accessibilityLabel={`${selected ? "Current focus" : "Focus"} ${member.projectId} ${member.repositoryId}`}
                      disabled={selected}
                      key={`${member.projectId}/${member.repositoryId}`}
                      onPress={() => {
                        close();
                        onSelectFocus(member.projectId, member.repositoryId);
                      }}
                      variant={selected ? "primary" : "secondary"}
                    >
                      {selected ? "Current" : "Focus"}: {member.projectId} /{" "}
                      {member.repositoryId}
                    </Button>
                  );
                })}
              </SwitcherOptionsContent>
            </SwitcherOptions>
            <SwitcherActions>
              <Button onPress={close}>Close</Button>
            </SwitcherActions>
          </SwitcherCard>
        </SwitcherScrim>
      </Modal>
    </SwitcherSummary>
  );
}

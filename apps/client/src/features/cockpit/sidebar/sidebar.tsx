import { memo, type ReactNode, useMemo, useState } from "react";

import {
  attentionLabel,
  type CockpitState,
  type PortfolioIndex,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";
import { useGlobalSearchParams, useSegments } from "expo-router";

import {
  Badge,
  type BadgeTone,
  ScrollSurface,
  semanticLabelProps,
} from "../../../ui/atoms";
import { formatCount } from "../../../ui/molecules";
import { type Navigation, useDensity } from "../../shell";
import { executorName } from "../lists";
import { useCockpitContext } from "../provider";

import { TreeView, type TreeViewLabels, type TreeViewNode } from "./stand-ins";
import {
  emptyCue,
  expandedWith,
  projectSidebarTree,
  type SidebarEntry,
  type SidebarNode,
  sidebarRoute,
  sidebarSelection,
  type SidebarTarget,
  sidebarTargetOf,
  type SidebarTree,
} from "./tree";

/** Names both the column and the tree in it. */
const REGION = "Workspaces, Projects and Sessions";

const TREE_LABELS: TreeViewLabels = {
  collapseNode: (label) => `Collapse ${label}`,
  expandNode: (label) => `Expand ${label}`,
  region: REGION,
};

const toneOf = ({ attention }: SidebarEntry): BadgeTone =>
  attention === "failed" || attention === "turn_failed" ? "danger" : "warning";

const countLabel = (count: number): string =>
  `${formatCount(count)} ${count === 1 ? "needs" : "need"} attention`;

/** What a row says it needs: a Session's reason, or the count below it. */
const attentionBadge = (entry: SidebarEntry) => {
  if (entry.attention !== undefined)
    return (
      <Badge tone={toneOf(entry)}>{attentionLabel(entry.attention)}</Badge>
    );
  if (entry.attentionCount === undefined) return;
  return (
    <View role="img" {...semanticLabelProps(countLabel(entry.attentionCount))}>
      <Badge tone="warning">{formatCount(entry.attentionCount)}</Badge>
    </View>
  );
};

/** A Project in a view over more than one Node says which Node holds it. */
const labelOf = ({ label }: SidebarNode, entry?: SidebarEntry): string =>
  entry?.kind === "project" && entry.nodeName !== undefined
    ? `${label} · ${entry.nodeName}`
    : label;

const treeNode = (tree: SidebarTree, node: SidebarNode): TreeViewNode => {
  const entry = tree.entries.get(node.id);
  const badge = entry === undefined ? undefined : attentionBadge(entry);
  return {
    ...(node.disabled === true ? { disabled: true } : {}),
    ...(badge === undefined ? {} : { icon: badge }),
    id: node.id,
    label: labelOf(node, entry),
    ...(node.nodes === undefined
      ? {}
      : { nodes: node.nodes.map((child) => treeNode(tree, child)) }),
  };
};

function Note({ children }: { readonly children: string }) {
  return (
    <Text
      color="$mutedForeground"
      fontSize="$meta"
      paddingHorizontal="$space3"
      paddingVertical="$space2"
    >
      {children}
    </Text>
  );
}

type TreeProps = {
  readonly index: PortfolioIndex;
  readonly navigation: Navigation;
  readonly status: CockpitState["status"];
  readonly target?: SidebarTarget;
};

/**
 * The Workspaces > Projects > Sessions tree, built from the portfolio the
 * cockpit already reads. A row opens its page; the page the URL names
 * selects its row and opens the rows above it. The tree outlives page
 * changes, so the rows a person opened, the scroll and the focus stay.
 * Its props are the portfolio, the navigation and the target, so a
 * keystroke that changes the cockpit's UI state, such as a triage `j`,
 * does not draw it again.
 */
const WorkspaceTree = memo(function WorkspaceTree({
  index,
  navigation,
  status,
  target,
}: TreeProps) {
  const tree = useMemo(
    () =>
      projectSidebarTree(index, {
        executorName,
        ...(target === undefined ? {} : { target }),
      }),
    [index, target],
  );
  const selection =
    target === undefined ? { expandedIds: [] } : sidebarSelection(tree, target);
  const [expandedIds, setExpandedIds] = useState<readonly string[]>(
    selection.expandedIds,
  );
  // A new place in the tree opens its rows; the rest stays as the person
  // left it.
  const place = selection.expandedIds.join("\n");
  const [shownPlace, setShownPlace] = useState(place);
  if (shownPlace !== place) {
    setShownPlace(place);
    setExpandedIds(expandedWith(expandedIds, selection.expandedIds));
  }
  const nodes = useMemo(
    () => tree.nodes.map((node) => treeNode(tree, node)),
    [tree],
  );
  const cue = nodes.length === 0 ? emptyCue(status) : undefined;
  return (
    <>
      {tree.note === undefined ? undefined : <Note>{tree.note}</Note>}
      {cue === undefined ? undefined : <Note>{cue}</Note>}
      {nodes.length === 0 ? undefined : (
        <TreeView
          expandedIds={expandedIds}
          labels={TREE_LABELS}
          nodes={nodes}
          onExpandedIdsChange={setExpandedIds}
          onSelectedIdsChange={([id]) => {
            const entry = id === undefined ? undefined : tree.entries.get(id);
            if (id === undefined || entry === undefined) return;
            navigation.go(sidebarRoute(entry));
          }}
          selectedIds={
            selection.selectedId === undefined ? [] : [selection.selectedId]
          }
          selectionMode="single"
        />
      )}
    </>
  );
});

/** The cockpit's left column on a wide window. */
const CockpitSidebar = memo(function CockpitSidebar(props: TreeProps) {
  return (
    <View
      backgroundColor="$sidebar"
      borderRightColor="$border"
      borderRightWidth={1}
      paddingHorizontal="$space2"
      paddingVertical="$space3"
      role="complementary"
      width="$sidebarLeftDefault"
      {...semanticLabelProps(REGION)}
    >
      <ScrollSurface flex={1}>
        <WorkspaceTree {...props} />
      </ScrollSurface>
    </View>
  );
});

/**
 * The one reader of the cockpit context. It runs again on every change of
 * the context and does no more than hand the column its props. A browser
 * without the Desktop host reads no portfolio, so it gets no column.
 */
function PortfolioSidebar({ target }: { readonly target?: SidebarTarget }) {
  const { navigation, state } = useCockpitContext();
  if (state === undefined) return null;
  return (
    <CockpitSidebar
      index={state.index}
      navigation={navigation}
      status={state.status}
      {...(target === undefined ? {} : { target })}
    />
  );
}

/**
 * The Workspace, Project or Session the URL names. The object stays the same
 * while the page does, so a typed search never rebuilds the tree.
 */
const useTarget = (): SidebarTarget | undefined => {
  const [segment] = useSegments();
  const { projectId, sessionId, workspaceId } = useGlobalSearchParams<{
    projectId?: string;
    sessionId?: string;
    workspaceId?: string;
  }>();
  const { id, kind } =
    sidebarTargetOf(segment, workspaceId ?? projectId ?? sessionId) ?? {};
  return useMemo(
    () => (id === undefined || kind === undefined ? undefined : { id, kind }),
    [id, kind],
  );
};

/**
 * The Workspaces tree beside the routes. It mounts once above them, so
 * moving between pages keeps its open rows, scroll and focus; a phone-width
 * window leaves it out.
 */
export function SidebarLayout({ children }: { readonly children: ReactNode }) {
  const compact = useDensity() === "compact";
  const target = useTarget();
  return (
    <View flex={1} flexDirection="row" minHeight={0}>
      {compact ? undefined : (
        <PortfolioSidebar {...(target === undefined ? {} : { target })} />
      )}
      <View flex={1} minHeight={0} minWidth={0}>
        {children}
      </View>
    </View>
  );
}

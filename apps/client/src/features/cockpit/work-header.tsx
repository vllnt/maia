import {
  ALL_NODES,
  type CockpitState,
  type OverviewGroupId,
} from "@maiaos/client-core/cockpit";
import type { CommandId } from "@maiaos/client-core/commands";
import type { NodeView } from "@maiaos/client-core/node-registry";
import { Text, View } from "@tamagui/core";

import {
  Badge,
  Button,
  IconButton,
  type IconGlyph,
  semanticLabelProps,
} from "../../ui/atoms";
import { ViewHeader } from "../../ui/molecules";

import { GROUP_TITLES } from "./lists";
import type { CockpitUiAction, CockpitView } from "./ui.model";

type Dispatch = (action: CockpitUiAction) => void;

const healthTone = (node?: NodeView) => {
  if (node?.health === "ready") return "positive" as const;
  if (node?.health === "unreachable") return "danger" as const;
  return "warning" as const;
};

function NodeBadge({ node }: { readonly node?: NodeView }) {
  const label = `${node?.hostLabel ?? "Node"} · ${node?.health ?? "connecting"}`;
  return (
    <View {...semanticLabelProps(`Node ${label}`)} role="status">
      <Badge tone={healthTone(node)}>{label}</Badge>
    </View>
  );
}

/** The Nodes the panel shows and which one it narrows to, if any. */
export type NodeChoice = {
  readonly filter: string;
  readonly onFilter: (nodeId: string) => void;
  /** Nodes with a cockpit; the filter cannot narrow to a Node that is not ready. */
  readonly selectable: ReadonlySet<string>;
  readonly views: readonly NodeView[];
};

/** Desktop never adds a Node itself; the CLI does (`maia node add`). */
export const ADD_NODE_HINT =
  "Add a Node from a terminal: maia node add <user@host> --release <maia-node.release.json> --node-runtime <node> --name <name>. It appears here within a minute.";

/** Every Node with its health; pressing one narrows the view to its Sessions. */
function NodeFilter({ nodes }: { readonly nodes: NodeChoice }) {
  const choices = [
    { label: "All Nodes", nodeId: ALL_NODES, selectable: true },
    ...nodes.views.map((node) => ({
      label: `${node.hostLabel} · ${node.health}`,
      nodeId: node.nodeId,
      selectable: nodes.selectable.has(node.nodeId),
    })),
  ];
  return (
    <View
      flexDirection="row"
      flexShrink={1}
      flexWrap="wrap"
      gap="$space1"
      minWidth={0}
      role="group"
      {...semanticLabelProps("Nodes")}
    >
      {choices.map((choice) => (
        <Button
          disabled={!choice.selectable}
          key={choice.nodeId}
          onPress={() => {
            nodes.onFilter(choice.nodeId);
          }}
          pressed={nodes.filter === choice.nodeId}
          size="compact"
          variant={nodes.filter === choice.nodeId ? "secondary" : "ghost"}
        >
          {choice.label}
        </Button>
      ))}
    </View>
  );
}

/** Why each unreachable Node is unreachable, in ssh's or the Node's words. */
function NodeReasons({ nodes }: { readonly nodes: readonly NodeView[] }) {
  return nodes
    .filter((node) => node.health === "unreachable")
    .map((node) => (
      <Text
        color="$mutedForeground"
        fontSize="$caption"
        key={node.nodeId}
        role="status"
      >
        {`${node.hostLabel}${node.address === undefined ? "" : ` (${node.address})`} is unreachable: ${node.lastFailure ?? "no reason given"}`}
      </Text>
    ));
}

/** The Node filter, the way to add a Node and why any Node is unreachable. */
function NodeRow({
  dispatch,
  nodes,
}: {
  readonly dispatch: Dispatch;
  readonly nodes: NodeChoice;
}) {
  return (
    <View gap="$space1">
      <View
        alignItems="center"
        flexDirection="row"
        flexWrap="wrap"
        gap="$space2"
      >
        {nodes.views.length > 1 ? <NodeFilter nodes={nodes} /> : undefined}
        <Button
          onPress={() => {
            dispatch({ notice: ADD_NODE_HINT, type: "notice" });
          }}
          size="compact"
          variant="ghost"
        >
          Add a Node
        </Button>
      </View>
      <NodeReasons nodes={nodes.views} />
    </View>
  );
}

/**
 * Header tools; creation sits in the overview toolbar and the dock. Compact
 * layouts keep search; the `?` key still opens the shortcuts.
 */
const TOOLS: readonly {
  readonly command: CommandId;
  readonly glyph?: IconGlyph;
  readonly label: string;
}[] = [
  { command: "launcher.open", glyph: "search", label: "Search" },
  { command: "help.toggle", label: "Shortcuts" },
];

const COMPACT_TOOLS = 1;

const VIEW_TITLES: Readonly<Record<CockpitView, string | undefined>> = {
  attention: "Needs attention",
  group: undefined,
  onboarding: "Get started",
  overview: undefined,
  portfolio: "All Sessions",
};

/** A group view takes its group's title; the overview, its scope's. */
const viewTitle = (
  view: CockpitView,
  group?: OverviewGroupId,
  scopeName?: string,
) =>
  VIEW_TITLES[view] ??
  (view === "group" && group !== undefined ? GROUP_TITLES[group] : undefined) ??
  scopeName ??
  "Work";

function ViewTabs({
  attention,
  dispatch,
  total,
  view,
}: {
  readonly attention: number;
  readonly dispatch: Dispatch;
  readonly total: number;
  readonly view: CockpitView;
}) {
  const tabs: readonly {
    readonly label: string;
    readonly view: CockpitView;
  }[] = [
    { label: "Overview", view: "overview" },
    { label: `Needs attention ${String(attention)}`, view: "attention" },
    { label: `All Sessions ${String(total)}`, view: "portfolio" },
    { label: "Get started", view: "onboarding" },
  ];
  return (
    <View
      flexDirection="row"
      flexWrap="wrap"
      gap="$space1"
      role="group"
      {...semanticLabelProps("Work views")}
    >
      {tabs.map((tab) => (
        <Button
          key={tab.view}
          onPress={() => {
            dispatch({ type: "view", view: tab.view });
          }}
          pressed={view === tab.view}
          size="compact"
          variant={view === tab.view ? "secondary" : "ghost"}
        >
          {tab.label}
        </Button>
      ))}
    </View>
  );
}

function Tools({
  compact,
  dispatch,
}: {
  readonly compact: boolean;
  readonly dispatch: Dispatch;
}) {
  return TOOLS.slice(0, compact ? COMPACT_TOOLS : undefined).map((tool) => (
    <IconButton
      {...(tool.glyph === undefined ? {} : { glyph: tool.glyph })}
      key={tool.command}
      label={tool.label}
      onPress={() => {
        dispatch({ command: tool.command, ids: [], type: "command" });
      }}
      variant="surface"
    >
      {tool.glyph === undefined ? (
        <Text
          aria-hidden
          color="$foreground"
          fontSize="$control"
          fontWeight="600"
        >
          ?
        </Text>
      ) : undefined}
    </IconButton>
  ));
}

/**
 * The work panel's header: the view title with its way back, Node health,
 * the creation and search entry points and the three views.
 */
export function WorkHeader({
  compact,
  dispatch,
  group,
  nodes,
  scopeName,
  state,
  view,
}: {
  /** Narrow panels move Node health below the title and keep search. */
  readonly compact: boolean;
  readonly dispatch: Dispatch;
  /** The overview group a `group` view lists. */
  readonly group?: OverviewGroupId;
  readonly nodes: NodeChoice;
  /** The narrowed Workspace or Project, if any. */
  readonly scopeName?: string;
  readonly state: CockpitState;
  readonly view: CockpitView;
}) {
  const [single] = nodes.views.length === 1 ? nodes.views : [];
  return (
    <View gap="$space2">
      <ViewHeader
        backLabel="Back to overview"
        {...(view === "overview"
          ? {}
          : {
              onBack: () => {
                dispatch({ type: "view", view: "overview" });
              },
            })}
        title={viewTitle(view, group, scopeName)}
      >
        {compact || single === undefined ? undefined : (
          <NodeBadge node={single} />
        )}
        <Tools compact={compact} dispatch={dispatch} />
      </ViewHeader>
      <View
        alignItems="center"
        flexDirection="row"
        flexWrap="wrap"
        gap="$space2"
      >
        {compact && single !== undefined ? (
          <NodeBadge node={single} />
        ) : undefined}
        <ViewTabs
          attention={state.attention.length}
          dispatch={dispatch}
          total={state.index.sessions.size}
          view={view}
        />
        {state.index.coverage === "truncated" ? (
          <Badge tone="warning">Partial: limits reached</Badge>
        ) : undefined}
        {state.runtimeCoverage === "partial" ? (
          <Badge tone="warning">Runtime list capped</Badge>
        ) : undefined}
      </View>
      <NodeRow dispatch={dispatch} nodes={nodes} />
    </View>
  );
}

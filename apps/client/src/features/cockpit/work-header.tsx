import type {
  CockpitState,
  OverviewGroupId,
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
  if (node?.health === "offline") return "danger" as const;
  return "warning" as const;
};

function NodeBadge({ node }: { readonly node?: NodeView }) {
  const label = `${node?.hostLabel ?? "Node"} · ${node?.health ?? "unknown"}`;
  return (
    <View {...semanticLabelProps(`Node ${label}`)} role="status">
      <Badge tone={healthTone(node)}>{label}</Badge>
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
  node,
  scopeName,
  state,
  view,
}: {
  /** Narrow panels move Node health below the title and keep search. */
  readonly compact: boolean;
  readonly dispatch: Dispatch;
  /** The overview group a `group` view lists. */
  readonly group?: OverviewGroupId;
  readonly node?: NodeView;
  /** The narrowed Workspace or Project, if any. */
  readonly scopeName?: string;
  readonly state: CockpitState;
  readonly view: CockpitView;
}) {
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
        {compact ? undefined : (
          <NodeBadge {...(node === undefined ? {} : { node })} />
        )}
        <Tools compact={compact} dispatch={dispatch} />
      </ViewHeader>
      <View
        alignItems="center"
        flexDirection="row"
        flexWrap="wrap"
        gap="$space2"
      >
        {compact ? (
          <NodeBadge {...(node === undefined ? {} : { node })} />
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
    </View>
  );
}

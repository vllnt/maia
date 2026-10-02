import type { CockpitState } from "@maiaos/client-core/cockpit";
import type { CommandId } from "@maiaos/client-core/commands";
import type { NodeView } from "@maiaos/client-core/node-registry";
import { View } from "@tamagui/core";

import { Badge, Button, Heading, semanticLabelProps } from "../../ui/atoms";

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

const TOOLS: readonly {
  readonly command: CommandId;
  readonly label: string;
}[] = [
  { command: "launcher.open", label: "Search" },
  { command: "session.new", label: "New Session" },
  { command: "session.bulkCreate", label: "Create many" },
  { command: "help.toggle", label: "Shortcuts" },
];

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
  return (
    <View
      flexDirection="row"
      gap="$space1"
      role="group"
      {...semanticLabelProps("Work views")}
    >
      <Button
        onPress={() => {
          dispatch({ type: "view", view: "attention" });
        }}
        pressed={view === "attention"}
        size="compact"
        variant={view === "attention" ? "primary" : "ghost"}
      >
        {`Needs attention ${String(attention)}`}
      </Button>
      <Button
        onPress={() => {
          dispatch({ type: "view", view: "portfolio" });
        }}
        pressed={view === "portfolio"}
        size="compact"
        variant={view === "portfolio" ? "primary" : "ghost"}
      >
        {`All Sessions ${String(total)}`}
      </Button>
    </View>
  );
}

/** Node health, coverage, the two views and the creation entry points. */
export function WorkHeader({
  dispatch,
  node,
  state,
  view,
}: {
  readonly dispatch: Dispatch;
  readonly node?: NodeView;
  readonly state: CockpitState;
  readonly view: CockpitView;
}) {
  return (
    <View gap="$space2">
      <View
        alignItems="center"
        flexDirection="row"
        flexWrap="wrap"
        gap="$space2"
      >
        <Heading
          color="$foreground"
          fontSize="$body"
          fontWeight="600"
          level={2}
        >
          Work
        </Heading>
        <NodeBadge {...(node === undefined ? {} : { node })} />
        {state.index.coverage === "truncated" ? (
          <Badge tone="warning">Partial: limits reached</Badge>
        ) : undefined}
        {state.runtimeCoverage === "partial" ? (
          <Badge tone="warning">Runtime list capped</Badge>
        ) : undefined}
        <View flex={1} />
        {TOOLS.map((tool) => (
          <Button
            key={tool.command}
            onPress={() => {
              dispatch({ command: tool.command, ids: [], type: "command" });
            }}
            size="compact"
            variant="secondary"
          >
            {tool.label}
          </Button>
        ))}
      </View>
      <ViewTabs
        attention={state.attention.length}
        dispatch={dispatch}
        total={state.index.sessions.size}
        view={view}
      />
    </View>
  );
}

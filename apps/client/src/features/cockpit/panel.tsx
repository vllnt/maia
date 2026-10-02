import { useEffect, useMemo, useReducer, useRef, useState } from "react";

import {
  ALL_NODES,
  type Cockpit,
  type CockpitClient,
  type CockpitState,
  combineCockpits,
  emptyPortfolioIndex,
  projectOverview,
  projectPortfolioList,
} from "@maiaos/client-core/cockpit";
import { View } from "@tamagui/core";

import { createPlatformCockpit, platformKeyboard } from "../../platform";
import { launchEffect } from "../../platform/runtime";
import type { InputFieldHandle } from "../../ui/atoms";
import { StatusPanel } from "../../ui/molecules";

import type { CreationTarget } from "./creation";
import { keyboardSurface } from "./keyboard-port";
import { useOnboarding } from "./onboarding";
import { OverlayHost } from "./overlay-host";
import {
  commandAvailable,
  type CommandTargets,
  runCommand,
} from "./run-command";
import type { SessionDetailControls } from "./session";
import {
  type CockpitUiAction,
  type CockpitUiState,
  initialCockpitUiFor,
  keyboardContext,
  reduceCockpitUi,
} from "./ui.model";
import { type NodeCockpit, useCockpit } from "./use-cockpit";
import { useKeyboardCommands } from "./use-keyboard-commands";
import { WorkBody } from "./work-body";
import type { NodeChoice } from "./work-header";

/** Panels at least this wide place the statistics beside the overview. */
const WIDE_PANEL = 960;

/**
 * The open view's projection, computed for that view alone: the overview
 * (bounded groups, or one group whole) or one page of all Sessions.
 */
const useProjection = (state: CockpitState, ui: CockpitUiState) => {
  const page = useMemo(
    () =>
      ui.view === "portfolio"
        ? projectPortfolioList(state.index, state.runtimes, ui.list)
        : undefined,
    [state.index, state.runtimes, ui.list, ui.view],
  );
  const grouped = ui.view === "overview" || ui.view === "group";
  const overview = useMemo(
    () =>
      grouped
        ? projectOverview({
            attention: state.attention,
            index: state.index,
            list: ui.list,
            ...(ui.view === "group"
              ? { previewRows: Number.POSITIVE_INFINITY }
              : {}),
            runtimes: state.runtimes,
          })
        : undefined,
    [grouped, state.attention, state.index, state.runtimes, ui.list, ui.view],
  );
  return { overview, page };
};

/**
 * The IDs the keyboard walks, in display order: the overview's shown rows,
 * one group, the attention items or the visible page. The selection
 * follows them as the Node reorders the list.
 */
function useVisible(
  state: CockpitState,
  ui: CockpitUiState,
  dispatch: (action: CockpitUiAction) => void,
) {
  const { overview, page } = useProjection(state, ui);
  const ids = useMemo(() => {
    if (ui.view === "attention")
      return state.attention.map((item) => item.sessionId);
    if (page !== undefined) return page.rows.map((row) => row.sessionId);
    return (overview?.groups ?? [])
      .filter((group) => ui.view !== "group" || group.id === ui.group)
      .flatMap((group) => group.rows.map((row) => row.sessionId));
  }, [overview, page, state.attention, ui.group, ui.view]);
  useEffect(() => {
    dispatch({ ids, type: "reconcile" });
  }, [dispatch, ids]);
  return { ids, overview, page };
}

/** The panel's measured width decides its density; it owns no other state. */
const usePanelWidth = () => {
  const [width, setWidth] = useState(0);
  return {
    compact: width < WIDE_PANEL / 2,
    onLayout: (event: { nativeEvent: { layout: { width: number } } }) => {
      setWidth(event.nativeEvent.layout.width);
    },
    wide: width >= WIDE_PANEL,
  };
};

const scopeName = (state: CockpitState, ui: CockpitUiState) => {
  const { scope } = ui.list;
  if (scope.kind === "workspace")
    return state.index.workspaces.get(scope.workspaceId)?.name;
  if (scope.kind === "project")
    return state.index.projects.get(scope.projectId)?.name;
  return;
};

const uiTargets = (
  ui: CockpitUiState,
  onToggleMaximized?: () => void,
): Pick<
  CommandTargets,
  "focused" | "onToggleMaximized" | "selectedId" | "view"
> => ({
  ...(ui.focused === undefined ? {} : { focused: ui.focused }),
  ...(onToggleMaximized === undefined ? {} : { onToggleMaximized }),
  ...(ui.selection.selectedId === undefined
    ? {}
    : { selectedId: ui.selection.selectedId }),
  view: ui.view,
});

/** Where the shown view's actions go: each Session's own Node. */
type Routing = {
  readonly attachFor: (sessionId: string) => NodeCockpit["attach"];
  readonly clientFor: (sessionId: string) => CockpitClient;
  readonly cockpitFor: (sessionId: string) => Cockpit;
  readonly creationTargets: readonly [CreationTarget, ...CreationTarget[]];
  /** This computer's Node, which first-run setup configures. */
  readonly local: CockpitClient;
};

type ReadyProps = {
  readonly nodes: NodeChoice;
  readonly onToggleMaximized?: () => void;
  readonly routing: Routing;
  readonly state: CockpitState;
};

/** An empty Node opens on Get started; otherwise on the overview. */
const useCockpitUi = (state: CockpitState) =>
  useReducer(reduceCockpitUi, state.index, initialCockpitUiFor);

function ReadyCockpit({
  nodes,
  onToggleMaximized,
  routing,
  state,
}: ReadyProps) {
  const [ui, dispatch] = useCockpitUi(state);
  const onboarding = useOnboarding(routing.local);
  const controls = useRef<SessionDetailControls>(undefined);
  const filterRef = useRef<InputFieldHandle>(null);
  const { ids, overview, page } = useVisible(state, ui, dispatch);
  const { compact, onLayout, wide } = usePanelWidth();
  const scope = scopeName(state, ui);
  const targets = {
    controls,
    dispatch,
    filterRef,
    ids,
    ...uiTargets(ui, onToggleMaximized),
  };
  const keymap = useKeyboardCommands(
    platformKeyboard,
    (press) => keyboardContext(ui, press),
    (command, press) => runCommand(targets, command, press),
  );
  return (
    <View
      backgroundColor="$background"
      flex={1}
      gap="$space4"
      id={keyboardSurface("work")}
      minHeight={0}
      onLayout={onLayout}
      padding={wide ? "$space6" : "$space4"}
    >
      <WorkBody
        attachFor={routing.attachFor}
        clientFor={routing.clientFor}
        compact={compact}
        dispatch={dispatch}
        filterRef={filterRef}
        onboarding={onboarding}
        onControls={(next) => {
          controls.current = next;
        }}
        {...(overview === undefined ? {} : { overview })}
        {...(page === undefined ? {} : { page })}
        nodes={nodes}
        {...(scope === undefined ? {} : { scopeName: scope })}
        state={state}
        ui={ui}
        wide={wide}
      />
      <OverlayHost
        available={(command) => commandAvailable(targets, command)}
        cockpitFor={routing.cockpitFor}
        creationTargets={routing.creationTargets}
        dispatch={dispatch}
        keymap={keymap}
        mac={platformKeyboard.mac}
        onNotice={(notice) => {
          dispatch({ notice, type: "notice" });
        }}
        state={state}
        ui={ui}
      />
    </View>
  );
}

type NodeViewInput = {
  readonly cockpits: readonly NodeCockpit[];
  readonly filter: string;
  readonly states: ReadonlyMap<string, CockpitState>;
};

/**
 * The state the panel shows: one Node's, or with more than one Node and no
 * filter, every Node's combined.
 */
const shownState = ({ cockpits, filter, states }: NodeViewInput) => {
  const parts = cockpits.flatMap(({ node }) => {
    const state = states.get(node.nodeId);
    return state === undefined ? [] : [{ node, state }];
  });
  if (cockpits.length > 1 && filter === ALL_NODES)
    return parts.length === 0 ? undefined : combineCockpits(parts);
  return states.get(
    filter === ALL_NODES ? (cockpits[0]?.node.nodeId ?? "") : filter,
  );
};

const creationTarget =
  (states: NodeViewInput["states"]) =>
  ({ client, node }: NodeCockpit): CreationTarget => ({
    client,
    index: states.get(node.nodeId)?.index ?? emptyPortfolioIndex(node.nodeId),
    node,
  });

/** Each Session goes to its own Node; New Session starts on the shown one. */
const routingFor = (
  { cockpits, filter, states }: NodeViewInput,
  shown?: CockpitState,
) => {
  const [first] = cockpits;
  if (first === undefined) return;
  const owner = (sessionId: string): NodeCockpit => {
    const nodeId =
      filter === ALL_NODES
        ? shown?.index.sessionNodes?.get(sessionId)?.nodeId
        : filter;
    return (
      cockpits.find((candidate) => candidate.node.nodeId === nodeId) ?? first
    );
  };
  const lead = cockpits.find(({ node }) => node.nodeId === filter) ?? first;
  const routing: Routing = {
    attachFor: (sessionId) => owner(sessionId).attach,
    clientFor: (sessionId) => owner(sessionId).client,
    cockpitFor: (sessionId) => owner(sessionId).cockpit,
    creationTargets: [
      creationTarget(states)(lead),
      ...cockpits
        .filter((candidate) => candidate !== lead)
        .map(creationTarget(states)),
    ],
    local: first.client,
  };
  return routing;
};

/** The shown state and where its actions go, recomputed when an input changes. */
const useNodeView = ({ cockpits, filter, states }: NodeViewInput) =>
  useMemo(() => {
    const input = { cockpits, filter, states };
    const state = shownState(input);
    return { routing: routingFor(input, state), state };
  }, [cockpits, filter, states]);

/**
 * The work panel's cockpit: what needs attention, every Session of the
 * Node, a launcher and fast creation, keyboard first. It renders the
 * client-core cockpit and starts its effects; it decides nothing.
 */
export function CockpitPanel({
  onToggleMaximized,
}: {
  readonly onToggleMaximized?: () => void;
}) {
  const platform = useMemo(() => createPlatformCockpit(), []);
  const { cockpits, nodes, states } = useCockpit(platform);
  const [filter, setFilter] = useState(ALL_NODES);
  const { routing, state } = useNodeView({ cockpits, filter, states });
  if (platform.availability === "unavailable")
    return (
      <StatusPanel
        body="This client has no reviewed Node transport for the work panel, so it shows nothing rather than invented data."
        kind="empty"
        title="Work panel unavailable"
      />
    );
  // A Node chosen alone keeps its header, so the filter stays reachable.
  const alone = cockpits.length > 1 && filter !== ALL_NODES;
  if (
    state === undefined ||
    routing === undefined ||
    (!alone && state.status === "loading" && state.index.sessions.size === 0)
  )
    return (
      <StatusPanel
        body="Reading Workspaces, Projects and Sessions from the Node."
        kind="loading"
        title="Loading work…"
      />
    );
  if (!alone && state.status === "error" && state.index.sessions.size === 0)
    return (
      <StatusPanel
        actionLabel="Try again"
        body={`The Node did not return the portfolio (${state.error ?? "unknown"}). Nothing changed.`}
        kind="error"
        onAction={() => {
          cockpits.forEach(({ cockpit }) => {
            launchEffect(cockpit.reload);
          });
        }}
        title="Couldn’t load work"
      />
    );
  return (
    <ReadyCockpit
      key={filter}
      nodes={{
        filter,
        onFilter: setFilter,
        selectable: new Set(cockpits.map(({ node }) => node.nodeId)),
        views: nodes,
      }}
      routing={routing}
      state={state}
      {...(onToggleMaximized === undefined ? {} : { onToggleMaximized })}
    />
  );
}

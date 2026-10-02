import { useEffect, useMemo, useReducer, useRef } from "react";

import {
  type Cockpit,
  type CockpitState,
  projectPortfolioList,
} from "@maiaos/client-core/cockpit";
import type { NodeView } from "@maiaos/client-core/node-registry";
import { Text, View } from "@tamagui/core";

import { createPlatformCockpit, platformKeyboard } from "../../platform";
import { launchEffect } from "../../platform/runtime";
import type { InputFieldHandle } from "../../ui/atoms";
import { StatusPanel } from "../../ui/molecules";

import { keyboardSurface } from "./keyboard-port";
import { OverlayHost } from "./overlay-host";
import type { CockpitPlatform } from "./platform-port";
import {
  commandAvailable,
  type CommandTargets,
  runCommand,
} from "./run-command";
import type { SessionDetailControls } from "./session";
import {
  type CockpitUiAction,
  type CockpitUiState,
  initialCockpitUi,
  keyboardContext,
  reduceCockpitUi,
} from "./ui.model";
import { useCockpit } from "./use-cockpit";
import { useKeyboardCommands } from "./use-keyboard-commands";
import { WorkBody } from "./work-body";
import { WorkHeader } from "./work-header";

type Ready = Extract<CockpitPlatform, { availability: "desktop-local" }>;

/**
 * The IDs the keyboard walks, attention items or the visible page; the
 * selection follows them as the Node reorders the list.
 */
function useVisible(
  state: CockpitState,
  ui: CockpitUiState,
  dispatch: (action: CockpitUiAction) => void,
) {
  const page = useMemo(
    () => projectPortfolioList(state.index, state.runtimes, ui.list),
    [state.index, state.runtimes, ui.list],
  );
  const ids = useMemo(
    () =>
      ui.view === "attention"
        ? state.attention.map((item) => item.sessionId)
        : page.rows.map((row) => row.sessionId),
    [page, state.attention, ui.view],
  );
  useEffect(() => {
    dispatch({ ids, type: "reconcile" });
  }, [dispatch, ids]);
  return { ids, page };
}

/** A polite live region for short command feedback. */
function Notice({ text }: { readonly text: string }) {
  return text === "" ? null : (
    <Text
      aria-live="polite"
      color="$mutedForeground"
      fontSize="$caption"
      role="status"
    >
      {text}
    </Text>
  );
}

const uiTargets = (
  ui: CockpitUiState,
  onToggleMaximized?: () => void,
): Pick<CommandTargets, "focused" | "onToggleMaximized" | "selectedId"> => ({
  ...(ui.focused === undefined ? {} : { focused: ui.focused }),
  ...(onToggleMaximized === undefined ? {} : { onToggleMaximized }),
  ...(ui.selection.selectedId === undefined
    ? {}
    : { selectedId: ui.selection.selectedId }),
});

type ReadyProps = {
  readonly cockpit?: Cockpit;
  readonly node?: NodeView;
  readonly onToggleMaximized?: () => void;
  readonly platform: Ready;
  readonly state: CockpitState;
};

function ReadyCockpit({
  cockpit,
  node,
  onToggleMaximized,
  platform,
  state,
}: ReadyProps) {
  const [ui, dispatch] = useReducer(reduceCockpitUi, initialCockpitUi);
  const controls = useRef<SessionDetailControls>(undefined);
  const filterRef = useRef<InputFieldHandle>(null);
  const { ids, page } = useVisible(state, ui, dispatch);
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
      flex={1}
      gap="$space2"
      id={keyboardSurface("work")}
      minHeight={0}
      padding="$space2"
    >
      <WorkHeader
        dispatch={dispatch}
        state={state}
        view={ui.view}
        {...(node === undefined ? {} : { node })}
      />
      <Notice text={ui.notice ?? ""} />
      <WorkBody
        client={platform.client}
        dispatch={dispatch}
        filterRef={filterRef}
        onControls={(next) => {
          controls.current = next;
        }}
        page={page}
        state={state}
        ui={ui}
      />
      <OverlayHost
        available={(command) => commandAvailable(targets, command)}
        client={platform.client}
        dispatch={dispatch}
        keymap={keymap}
        mac={platformKeyboard.mac}
        onNotice={(notice) => {
          dispatch({ notice, type: "notice" });
        }}
        state={state}
        {...(cockpit === undefined ? {} : { cockpit })}
        ui={ui}
      />
    </View>
  );
}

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
  const { cockpit, nodes, state } = useCockpit(platform);
  if (platform.availability === "unavailable")
    return (
      <StatusPanel
        body="This client has no reviewed Node transport for the work panel, so it shows nothing rather than invented data."
        kind="empty"
        title="Work panel unavailable"
      />
    );
  if (
    state === undefined ||
    (state.status === "loading" && state.index.sessions.size === 0)
  )
    return (
      <StatusPanel
        body="Reading Workspaces, Projects and Sessions from the Node."
        kind="loading"
        title="Loading work…"
      />
    );
  if (state.status === "error" && state.index.sessions.size === 0)
    return (
      <StatusPanel
        actionLabel="Try again"
        body={`The Node did not return the portfolio (${state.error ?? "unknown"}). Nothing changed.`}
        kind="error"
        onAction={() => {
          if (cockpit !== undefined) launchEffect(cockpit.reload);
        }}
        title="Couldn’t load work"
      />
    );
  const [node] = nodes;
  return (
    <ReadyCockpit
      {...(cockpit === undefined ? {} : { cockpit })}
      platform={platform}
      state={state}
      {...(node === undefined ? {} : { node })}
      {...(onToggleMaximized === undefined ? {} : { onToggleMaximized })}
    />
  );
}

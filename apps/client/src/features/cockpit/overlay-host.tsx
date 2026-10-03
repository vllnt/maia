import type {
  Cockpit,
  CockpitState,
  CommandAvailability,
} from "@maiaos/client-core/cockpit";
import type { CompiledKeymap } from "@maiaos/client-core/commands";

import { CreateSheet, type CreationTarget } from "./creation";
import { LifecycleConfirm } from "./lifecycle-confirm";
import { Launcher, ShortcutHelp } from "./overlays";
import type { CockpitUiAction, CockpitUiState } from "./ui.model";

type Props = {
  readonly available: CommandAvailability;
  /** The cockpit of the Node that holds a Session. */
  readonly cockpitFor: (sessionId: string) => Cockpit;
  /** The Nodes New Session can start on, the shown one first. */
  readonly creationTargets: readonly [CreationTarget, ...CreationTarget[]];
  readonly dispatch: (action: CockpitUiAction) => void;
  readonly keymap: CompiledKeymap;
  readonly mac: boolean;
  readonly onNotice: (notice: string) => void;
  readonly state: CockpitState;
  readonly ui: CockpitUiState;
};

/** "<Project> · <Agent>": what a person recognizes, never an ID. */
const describe = (state: CockpitState, sessionId: string) => {
  const session = state.index.sessions.get(sessionId);
  const project =
    state.index.projects.get(session?.projectId ?? "")?.name ?? "Session";
  const agent = session?.executor?.kind;
  if (agent === undefined) return project;
  return `${project} · ${agent === "claude-code" ? "Claude Code" : "Codex"}`;
};

/** New Session opens on the Node that holds the narrowed Project, if any. */
function NewSession({
  close,
  dispatch,
  mode,
  scope,
  targets,
  text,
}: {
  readonly close: () => void;
  readonly dispatch: Props["dispatch"];
  readonly mode: "bulk" | "single";
  readonly scope: Props["ui"]["list"]["scope"];
  readonly targets: Props["creationTargets"];
  readonly text?: string;
}) {
  const owner =
    scope.kind === "project"
      ? targets.find(({ index }) => index.projects.has(scope.projectId))
      : undefined;
  return (
    <CreateSheet
      {...(owner === undefined || scope.kind !== "project"
        ? {}
        : {
            initialNodeId: owner.node.nodeId,
            initialProjectId: scope.projectId,
          })}
      {...(text === undefined ? {} : { initialText: text })}
      mode={mode}
      onBusy={(busy) => {
        dispatch({ busy, type: "creation-busy" });
      }}
      onClose={close}
      targets={targets}
    />
  );
}

/** The one open overlay: launcher, help, creation or a lifecycle confirmation. */
export function OverlayHost(props: Props) {
  const {
    available,
    cockpitFor,
    creationTargets,
    dispatch,
    keymap,
    mac,
    onNotice,
    state,
    ui,
  } = props;
  const {
    list: { scope },
    overlay,
  } = ui;
  const close = () => {
    dispatch({ type: "overlay" });
  };
  if (overlay === undefined) return null;
  if (overlay.kind === "launcher")
    return (
      <Launcher
        available={available}
        index={state.index}
        onChoose={(result) => {
          dispatch({ result, type: "choose" });
        }}
        onClose={close}
        scope={scope}
      />
    );
  if (overlay.kind === "help")
    return <ShortcutHelp keymap={keymap} mac={mac} onClose={close} />;
  if (overlay.kind === "new" || overlay.kind === "bulk")
    return (
      <NewSession
        close={close}
        dispatch={dispatch}
        mode={overlay.kind === "bulk" ? "bulk" : "single"}
        scope={scope}
        targets={creationTargets}
        {...(overlay.kind === "new" && overlay.text !== undefined
          ? { text: overlay.text }
          : {})}
      />
    );
  return (
    <LifecycleConfirm
      action={overlay.action}
      cockpit={cockpitFor(overlay.sessionId)}
      key={`${overlay.action}:${overlay.sessionId}`}
      onClose={close}
      onNotice={onNotice}
      sessionId={overlay.sessionId}
      target={describe(state, overlay.sessionId)}
    />
  );
}

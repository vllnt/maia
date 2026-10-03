import type {
  Cockpit,
  CockpitState,
  CommandAvailability,
  LauncherResult,
} from "@maiaos/client-core/cockpit";
import type { CompiledKeymap } from "@maiaos/client-core/commands";

import { CreateSheet, type CreationTarget } from "../creation";
import { executorName } from "../lists";
import { Launcher, ShortcutHelp } from "../overlays";

import { LifecycleConfirm } from "./lifecycle-confirm";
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
  readonly onChoose: (result: LauncherResult) => void;
  readonly onNotice: (notice: string) => void;
  /** The Project the open page shows; new Sessions default to it. */
  readonly projectId?: string;
  readonly state: CockpitState;
  readonly ui: CockpitUiState;
};

/** The Session a confirmation names: its Project and executor. */
const describe = (state: CockpitState, sessionId: string) => {
  const session = state.index.sessions.get(sessionId);
  const project = state.index.projects.get(session?.projectId ?? "")?.name;
  return `${project ?? "This Session"}${project === undefined ? "" : ` · ${executorName(session?.executor?.kind)}`}`;
};

/** New Session opens on the Node that holds the open page's Project, if any. */
function NewSession({
  close,
  dispatch,
  mode,
  projectId,
  targets,
  text,
}: {
  readonly close: () => void;
  readonly dispatch: Props["dispatch"];
  readonly mode: "bulk" | "single";
  readonly projectId?: string;
  readonly targets: Props["creationTargets"];
  readonly text?: string;
}) {
  const owner =
    projectId === undefined
      ? undefined
      : targets.find(({ index }) => index.projects.has(projectId));
  return (
    <CreateSheet
      {...(owner === undefined || projectId === undefined
        ? {}
        : { initialNodeId: owner.node.nodeId, initialProjectId: projectId })}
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
    onChoose,
    onNotice,
    projectId,
    state,
    ui,
  } = props;
  const { overlay } = ui;
  const close = () => {
    dispatch({ type: "overlay" });
  };
  if (overlay === undefined) return null;
  if (overlay.kind === "launcher")
    return (
      <Launcher
        available={available}
        index={state.index}
        onChoose={onChoose}
        onClose={close}
        runtimes={state.runtimes}
        scope={
          projectId === undefined
            ? { kind: "all" }
            : { kind: "project", projectId }
        }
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
        {...(projectId === undefined ? {} : { projectId })}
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

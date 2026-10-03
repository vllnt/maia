import type {
  Cockpit,
  CockpitClient,
  CockpitState,
  CommandAvailability,
  LauncherResult,
} from "@maiaos/client-core/cockpit";
import type { CompiledKeymap } from "@maiaos/client-core/commands";

import { CreateSheet } from "../creation";
import { executorName } from "../lists";
import { Launcher, ShortcutHelp } from "../overlays";

import { StopConfirm } from "./stop-confirm";
import type { CockpitUiAction, CockpitUiState } from "./ui.model";

type Props = {
  readonly available: CommandAvailability;
  readonly client: CockpitClient;
  readonly cockpit?: Cockpit;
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

/** The one open overlay: launcher, help, creation or a destructive confirmation. */
export function OverlayHost(props: Props) {
  const {
    available,
    client,
    cockpit,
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
  if (overlay.kind === "new" || overlay.kind === "bulk") {
    return (
      <CreateSheet
        client={client}
        index={state.index}
        {...(projectId === undefined ? {} : { initialProjectId: projectId })}
        {...(overlay.kind === "new" && overlay.text !== undefined
          ? { initialText: overlay.text }
          : {})}
        mode={overlay.kind === "bulk" ? "bulk" : "single"}
        onBusy={(busy) => {
          dispatch({ busy, type: "creation-busy" });
        }}
        onClose={close}
      />
    );
  }
  if (cockpit === undefined) return null;
  return (
    <StopConfirm
      cockpit={cockpit}
      onClose={close}
      onNotice={onNotice}
      sessionId={overlay.sessionId}
      target={describe(state, overlay.sessionId)}
    />
  );
}

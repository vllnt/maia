import type {
  Cockpit,
  CockpitClient,
  CockpitState,
  CommandAvailability,
} from "@maiaos/client-core/cockpit";
import type { CompiledKeymap } from "@maiaos/client-core/commands";

import { CreateSheet } from "./creation";
import { LifecycleConfirm } from "./lifecycle-confirm";
import { Launcher, ShortcutHelp } from "./overlays";
import type { CockpitUiAction, CockpitUiState } from "./ui.model";

type Props = {
  readonly available: CommandAvailability;
  readonly client: CockpitClient;
  readonly cockpit?: Cockpit;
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

/** The one open overlay: launcher, help, creation or a lifecycle confirmation. */
export function OverlayHost(props: Props) {
  const {
    available,
    client,
    cockpit,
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
  if (overlay.kind === "new" || overlay.kind === "bulk") {
    return (
      <CreateSheet
        client={client}
        index={state.index}
        {...(scope.kind === "project"
          ? { initialProjectId: scope.projectId }
          : {})}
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
    <LifecycleConfirm
      action={overlay.action}
      cockpit={cockpit}
      onClose={close}
      onNotice={onNotice}
      sessionId={overlay.sessionId}
      target={describe(state, overlay.sessionId)}
    />
  );
}

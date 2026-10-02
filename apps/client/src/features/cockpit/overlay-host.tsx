import type { CockpitClient, CockpitState } from "@maiaos/client-core/cockpit";
import type { CompiledKeymap } from "@maiaos/client-core/commands";

import { CreateSheet } from "./creation";
import { ConfirmAction, Launcher, ShortcutHelp } from "./overlays";
import type {
  CockpitOverlay,
  CockpitUiAction,
  CockpitUiState,
} from "./ui.model";

type Props = {
  readonly client: CockpitClient;
  readonly dispatch: (action: CockpitUiAction) => void;
  readonly keymap: CompiledKeymap;
  readonly mac: boolean;
  readonly onInterrupt: () => void;
  readonly onStop: (sessionId: string) => void;
  readonly state: CockpitState;
  readonly ui: CockpitUiState;
};

const describe = (state: CockpitState, sessionId: string) => {
  const session = state.index.sessions.get(sessionId);
  const project =
    state.index.projects.get(session?.projectId ?? "")?.name ??
    "an unknown Project";
  return `${sessionId} in ${project} at revision ${session?.revision ?? "unknown"}.`;
};

function Destructive({
  onCancel,
  overlay,
  props,
}: {
  readonly onCancel: () => void;
  readonly overlay: Extract<CockpitOverlay, { sessionId: string }>;
  readonly props: Props;
}) {
  const { onInterrupt, onStop, state } = props;
  const target = describe(state, overlay.sessionId);
  return overlay.kind === "interrupt" ? (
    <ConfirmAction
      action="Interrupt turn"
      detail={`Interrupt the running turn of ${target} The turn settles as interrupted.`}
      onCancel={onCancel}
      onConfirm={() => {
        onCancel();
        onInterrupt();
      }}
    />
  ) : (
    <ConfirmAction
      action="Stop Session"
      detail={`Stop ${target} Queued turns fail, a running turn settles with an unknown outcome, and the Session can resume later.`}
      onCancel={onCancel}
      onConfirm={() => {
        onCancel();
        onStop(overlay.sessionId);
      }}
    />
  );
}

/** The one open overlay: launcher, help, creation or a destructive confirmation. */
export function OverlayHost(props: Props) {
  const { client, dispatch, keymap, mac, state, ui } = props;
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
        mode={overlay.kind === "bulk" ? "bulk" : "single"}
        onClose={close}
      />
    );
  }
  return <Destructive onCancel={close} overlay={overlay} props={props} />;
}

import { useEffect, useEffectEvent } from "react";

import type {
  CockpitState,
  CommandAvailability,
  LauncherResult,
  LifecycleAction,
} from "@maiaos/client-core/cockpit";
import type { CompiledKeymap } from "@maiaos/client-core/commands";
import { Result } from "effect";

import { CreateSheet, type CreationTarget } from "../creation";
import { executorName } from "../lists";
import { Launcher, ShortcutHelp } from "../overlays";

import { LifecycleConfirm } from "./lifecycle-confirm";
import type { Routing } from "./node-view";
import { routeRefusal } from "./route-copy";
import type { CockpitUiAction, CockpitUiState } from "./ui.model";

type Props = {
  readonly available: CommandAvailability;
  /** The Nodes New Session can start on, the shown one first. */
  readonly creationTargets: readonly [CreationTarget, ...CreationTarget[]];
  readonly dispatch: (action: CockpitUiAction) => void;
  readonly keymap: CompiledKeymap;
  readonly mac: boolean;
  readonly onChoose: (result: LauncherResult) => void;
  readonly onNotice: (notice: string) => void;
  /** The Node that holds a Session or Project, or why none may act on it. */
  readonly ownerOf: Routing["ownerOf"];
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

/**
 * New Session opens on the Node that holds the open page's Project. A Project
 * no single Node holds opens with no Node or Project chosen, so a person picks.
 */
function NewSession({
  close,
  dispatch,
  mode,
  ownerOf,
  projectId,
  targets,
  text,
}: {
  readonly close: () => void;
  readonly dispatch: Props["dispatch"];
  readonly mode: "bulk" | "single";
  readonly ownerOf: Props["ownerOf"];
  readonly projectId?: string;
  readonly targets: Props["creationTargets"];
  readonly text?: string;
}) {
  const owner =
    projectId === undefined ? undefined : ownerOf("project", projectId);
  return (
    <CreateSheet
      {...(owner === undefined || Result.isFailure(owner)
        ? {}
        : {
            initialNodeId: owner.success.node.nodeId,
            initialProjectId: projectId,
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

/**
 * A stop, resume or archive on the Node that holds the Session. A Session no
 * Node holds any more, as when a Node's registration changes, closes the
 * dialog, so it never returns with the Node. A Session that two Nodes'
 * indexes hold closes it with the reason.
 */
function LifecycleDialog({
  action,
  onClose,
  onNotice,
  ownerOf,
  sessionId,
  state,
}: {
  readonly action: LifecycleAction;
  readonly onClose: () => void;
  readonly onNotice: (notice: string) => void;
  readonly ownerOf: Props["ownerOf"];
  readonly sessionId: string;
  readonly state: CockpitState;
}) {
  const owner = ownerOf("session", sessionId);
  const reason = Result.isFailure(owner) ? owner.failure.reason : undefined;
  const refuse = useEffectEvent(() => {
    if (Result.isFailure(owner) && owner.failure.reason === "ambiguous")
      onNotice(`Couldn’t ${action}. ${routeRefusal(owner.failure)}`);
    onClose();
  });
  useEffect(() => {
    if (reason !== undefined) refuse();
  }, [reason]);
  if (Result.isFailure(owner)) return null;
  return (
    <LifecycleConfirm
      action={action}
      cockpit={owner.success.cockpit}
      key={`${action}:${sessionId}`}
      onClose={onClose}
      onNotice={onNotice}
      sessionId={sessionId}
      target={describe(state, sessionId)}
    />
  );
}

/** The one open overlay: launcher, help, creation or a lifecycle confirmation. */
export function OverlayHost(props: Props) {
  const {
    available,
    creationTargets,
    dispatch,
    keymap,
    mac,
    onChoose,
    onNotice,
    ownerOf,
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
        ownerOf={ownerOf}
        {...(projectId === undefined ? {} : { projectId })}
        targets={creationTargets}
        {...(overlay.kind === "new" && overlay.text !== undefined
          ? { text: overlay.text }
          : {})}
      />
    );
  return (
    <LifecycleDialog
      action={overlay.action}
      onClose={close}
      onNotice={onNotice}
      ownerOf={ownerOf}
      sessionId={overlay.sessionId}
      state={state}
    />
  );
}

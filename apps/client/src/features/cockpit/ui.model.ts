import {
  emptySelection,
  initialPortfolioList,
  type LauncherResult,
  moveSelection,
  type PortfolioListAction,
  type PortfolioListState,
  reconcileSelection,
  reducePortfolioList,
  type TriageSelection,
} from "@maiaos/client-core/cockpit";
import type { CommandContext, CommandId } from "@maiaos/client-core/commands";

export type CockpitView = "attention" | "portfolio";

export type CockpitOverlay =
  | { readonly kind: "bulk" }
  | { readonly kind: "help" }
  | { readonly kind: "interrupt"; readonly sessionId: string }
  | { readonly kind: "launcher" }
  | { readonly kind: "new" }
  | { readonly kind: "stop"; readonly sessionId: string };

/** Presentation state: what is open, selected and filtered. */
export type CockpitUiState = {
  readonly focused?: string;
  readonly list: PortfolioListState;
  /** A short status, for example why a key changed nothing. */
  readonly notice?: string;
  readonly overlay?: CockpitOverlay;
  readonly selection: TriageSelection;
  readonly view: CockpitView;
};

export type CockpitUiAction =
  | { readonly action: PortfolioListAction; readonly type: "list" }
  | {
      readonly command: CommandId;
      readonly ids: readonly string[];
      readonly type: "command";
      readonly unavailable?: string;
    }
  | { readonly ids: readonly string[]; readonly type: "reconcile" }
  | { readonly notice?: string; readonly type: "notice" }
  | { readonly overlay?: CockpitOverlay; readonly type: "overlay" }
  | { readonly result: LauncherResult; readonly type: "choose" }
  | { readonly sessionId?: string; readonly type: "focus" }
  | { readonly type: "view"; readonly view: CockpitView };

export const initialCockpitUi: CockpitUiState = {
  list: initialPortfolioList,
  selection: emptySelection,
  view: "attention",
};

/**
 * Which surface owns the keyboard now. A key typed into a field, or inside
 * a dialog the cockpit does not own, never triggers a single-key command.
 */
export const keyboardContext = (
  state: CockpitUiState,
  press: { readonly editable: boolean; readonly inDialog: boolean },
): Exclude<CommandContext, "global"> => {
  if (state.overlay !== undefined) return "overlay";
  return press.editable || press.inDialog ? "editor" : "list";
};

const selected = (state: CockpitUiState, ids: readonly string[]) =>
  reconcileSelection(ids, state.selection).selectedId;

const withoutFocus = ({
  focused: _focused,
  ...state
}: CockpitUiState): CockpitUiState => state;

const withoutOverlay = ({
  overlay: _overlay,
  ...state
}: CockpitUiState): CockpitUiState => state;

const showView = (state: CockpitUiState, view: CockpitView) => ({
  ...withoutFocus(state),
  selection: emptySelection,
  view,
});

const stopTarget = (state: CockpitUiState, ids: readonly string[]) => {
  const sessionId = state.focused ?? selected(state, ids);
  return sessionId === undefined
    ? state
    : { ...state, overlay: { kind: "stop" as const, sessionId } };
};

const openSelected = (state: CockpitUiState, ids: readonly string[]) => {
  const sessionId = selected(state, ids);
  return sessionId === undefined ? state : { ...state, focused: sessionId };
};

const OVERLAYS = new Map<CommandId, CockpitOverlay>([
  ["help.toggle", { kind: "help" }],
  ["launcher.open", { kind: "launcher" }],
  ["session.bulkCreate", { kind: "bulk" }],
  ["session.new", { kind: "new" }],
]);

/** Commands that change presentation; Node actions run in their hooks. */
const presentationCommand = (
  state: CockpitUiState,
  command: CommandId,
  ids: readonly string[],
): CockpitUiState => {
  const overlay = OVERLAYS.get(command);
  if (overlay !== undefined) return { ...state, overlay };
  if (command === "attention.next")
    return { ...state, selection: moveSelection(ids, state.selection, 1) };
  if (command === "attention.previous")
    return { ...state, selection: moveSelection(ids, state.selection, -1) };
  if (command === "attention.open") return openSelected(state, ids);
  if (command === "session.stop") return stopTarget(state, ids);
  if (command === "detail.close") return withoutFocus(state);
  if (command === "overlay.close") return withoutOverlay(state);
  if (command === "view.attention") return showView(state, "attention");
  if (command === "view.portfolio") return showView(state, "portfolio");
  return state;
};

const applyCommand = (
  state: CockpitUiState,
  action: Extract<CockpitUiAction, { type: "command" }>,
): CockpitUiState => {
  if (action.unavailable !== undefined)
    return { ...state, notice: action.unavailable };
  const { notice: _notice, ...next } = presentationCommand(
    state,
    action.command,
    action.ids,
  );
  return next;
};

const reconcile = (state: CockpitUiState, ids: readonly string[]) => {
  const selection = reconcileSelection(ids, state.selection);
  return selection.selectedId === state.selection.selectedId &&
    selection.position === state.selection.position
    ? state
    : { ...state, selection };
};

/** What choosing a launcher result does: narrow, open or run, never mutate. */
const launcherActions = (
  result: LauncherResult,
): readonly CockpitUiAction[] => {
  if (result.kind === "command")
    return [
      { type: "overlay" },
      {
        command: result.commandId,
        ids: [],
        type: "command",
        ...(result.unavailable === undefined
          ? {}
          : { unavailable: result.unavailable }),
      },
    ];
  if (result.kind === "session")
    return [{ sessionId: result.sessionId, type: "focus" }];
  const scope =
    result.kind === "workspace"
      ? { kind: "workspace" as const, workspaceId: result.workspaceId }
      : { kind: "project" as const, projectId: result.projectId };
  return [
    { type: "view", view: "portfolio" },
    { action: { scope, type: "scope" }, type: "list" },
    { type: "overlay" },
  ];
};

export const reduceCockpitUi = (
  state: CockpitUiState,
  action: CockpitUiAction,
): CockpitUiState => {
  switch (action.type) {
    case "choose":
      return launcherActions(action.result).reduce(reduceCockpitUi, state);
    case "command":
      return applyCommand(state, action);
    case "focus":
      return action.sessionId === undefined
        ? withoutFocus(state)
        : { ...withoutOverlay(state), focused: action.sessionId };
    case "list":
      return { ...state, list: reducePortfolioList(state.list, action.action) };
    case "notice":
      return action.notice === undefined
        ? { ...state, notice: "" }
        : { ...state, notice: action.notice };
    case "overlay":
      return action.overlay === undefined
        ? withoutOverlay(state)
        : { ...state, overlay: action.overlay };
    case "reconcile":
      return reconcile(state, action.ids);
    case "view":
      return showView(state, action.view);
  }
};

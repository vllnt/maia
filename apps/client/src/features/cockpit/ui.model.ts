import {
  emptySelection,
  initialPortfolioList,
  type LauncherResult,
  type LifecycleAction,
  moveSelection,
  type OverviewGroupId,
  type PortfolioIndex,
  type PortfolioListAction,
  type PortfolioListState,
  reconcileSelection,
  reducePortfolioList,
  type TriageSelection,
} from "@maiaos/client-core/cockpit";
import type { CommandContext, CommandId } from "@maiaos/client-core/commands";

/**
 * `overview` groups every Session by attention, active and settled; `group`
 * lists one of those groups whole; `attention` and `portfolio` are the full
 * attention list and the paged list of all Sessions; `onboarding` is Get
 * started, the first-run view of an empty Node.
 */
export type CockpitView =
  "attention" | "group" | "onboarding" | "overview" | "portfolio";

export type CockpitOverlay =
  | {
      readonly action: LifecycleAction;
      readonly kind: "lifecycle";
      readonly sessionId: string;
    }
  | { readonly kind: "bulk" }
  | { readonly kind: "help" }
  /** Stop, resume or archive one Session after a confirmation. */
  | { readonly kind: "launcher" }
  /** `text` carries a task typed into the command dock. */
  | { readonly kind: "new"; readonly text?: string };

/** Presentation state: what is open, selected and filtered. */
export type CockpitUiState = {
  /** A batch is running; the creation sheet stays open until it settles. */
  readonly creationBusy?: boolean;
  readonly focused?: string;
  /** Bumped when keyboard focus should move to the selected row. */
  readonly focusRequest: number;
  /** The overview group the `group` view lists. */
  readonly group?: OverviewGroupId;
  readonly list: PortfolioListState;
  /** A short status, for example why a key changed nothing. */
  readonly notice?: string;
  readonly overlay?: CockpitOverlay;
  readonly selection: TriageSelection;
  readonly view: CockpitView;
};

export type CockpitUiAction =
  | { readonly action: PortfolioListAction; readonly type: "list" }
  | { readonly busy: boolean; readonly type: "creation-busy" }
  | {
      readonly command: CommandId;
      readonly ids: readonly string[];
      readonly type: "command";
      readonly unavailable?: string;
    }
  | { readonly group: OverviewGroupId; readonly type: "show-group" }
  | { readonly ids: readonly string[]; readonly type: "reconcile" }
  | { readonly notice?: string; readonly type: "notice" }
  | { readonly overlay?: CockpitOverlay; readonly type: "overlay" }
  | { readonly result: LauncherResult; readonly type: "choose" }
  | { readonly sessionId?: string; readonly type: "focus" }
  | { readonly type: "view"; readonly view: CockpitView };

export const initialCockpitUi: CockpitUiState = {
  focusRequest: 0,
  list: initialPortfolioList,
  selection: emptySelection,
  view: "overview",
};

/** A Node with no Workspace and no Session opens on Get started. */
export const initialCockpitUiFor = (index: PortfolioIndex): CockpitUiState =>
  index.workspaces.size === 0 && index.sessions.size === 0
    ? { ...initialCockpitUi, view: "onboarding" }
    : initialCockpitUi;

/**
 * Which surface owns the keyboard now. A key typed into a field, or inside
 * a dialog the cockpit does not own, never triggers a single-key command.
 */
export const keyboardContext = (
  state: CockpitUiState,
  press: {
    readonly editable: boolean;
    readonly inDialog: boolean;
    readonly nowhere: boolean;
    readonly surface?: "composer" | "work";
  },
): Exclude<CommandContext, "global"> => {
  if (state.overlay !== undefined) return "overlay";
  if (press.editable || press.inDialog) return "editor";
  // List keys act on the cockpit: focus inside it, or nothing focused.
  return press.surface === "work" || press.nowhere ? "list" : "editor";
};

const selected = (state: CockpitUiState, ids: readonly string[]) =>
  reconcileSelection(ids, state.selection).selectedId;

/** Closing a detail returns keyboard focus to its row. */
const withoutFocus = ({
  focused: _focused,
  ...state
}: CockpitUiState): CockpitUiState => ({
  ...state,
  focusRequest: state.focusRequest + 1,
});

const withoutOverlay = ({
  overlay: _overlay,
  ...state
}: CockpitUiState): CockpitUiState => state;

const showView = (state: CockpitUiState, view: CockpitView) => ({
  ...withoutFocus(state),
  selection: emptySelection,
  view,
});

/** An overview group's "All" link lists that same group, unbounded. */
const showGroup = (state: CockpitUiState, group: OverviewGroupId) => ({
  ...showView(state, "group"),
  group,
});

/** Back closes the open Session, else returns a full list to the overview. */
const back = (state: CockpitUiState) =>
  state.focused === undefined && state.view !== "overview"
    ? showView(state, "overview")
    : withoutFocus(state);

/** A lifecycle key acts on the open Session, else on the selected row. */
const lifecycleTarget = (
  state: CockpitUiState,
  ids: readonly string[],
  action: LifecycleAction,
) => {
  const sessionId = state.focused ?? selected(state, ids);
  return sessionId === undefined
    ? state
    : {
        ...state,
        overlay: { action, kind: "lifecycle" as const, sessionId },
      };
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
  if (command === "attention.next" || command === "attention.previous")
    return {
      ...state,
      focusRequest: state.focusRequest + 1,
      selection: moveSelection(
        ids,
        state.selection,
        command === "attention.next" ? 1 : -1,
      ),
    };
  if (command === "attention.open") return openSelected(state, ids);
  if (command === "session.stop") return lifecycleTarget(state, ids, "stop");
  if (command === "session.archive")
    return lifecycleTarget(state, ids, "archive");
  if (command === "detail.close") return back(state);
  if (command === "overlay.close") return withoutOverlay(state);
  if (command === "view.attention") return showView(state, "attention");
  if (command === "view.portfolio") return showView(state, "portfolio");
  if (command === "view.onboarding") return showView(state, "onboarding");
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

const BUSY_NOTICE =
  "Sessions are being created; the sheet stays open until every item settles.";

/** While a batch runs, nothing may close or replace its sheet. */
const changesOverlay = (action: CockpitUiAction): boolean =>
  action.type === "overlay" ||
  action.type === "choose" ||
  (action.type === "command" &&
    (OVERLAYS.has(action.command) || action.command === "overlay.close"));

export const reduceCockpitUi = (
  state: CockpitUiState,
  action: CockpitUiAction,
): CockpitUiState =>
  state.creationBusy === true && changesOverlay(action)
    ? { ...state, notice: BUSY_NOTICE }
    : reduceAction(state, action);

/** Opening a Session also selects its row, so closing returns there. */
const focusOn = (state: CockpitUiState, sessionId?: string) =>
  sessionId === undefined
    ? withoutFocus(state)
    : {
        ...withoutOverlay(state),
        focused: sessionId,
        selection: {
          position: state.selection.position,
          selectedId: sessionId,
        },
      };

const reduceAction = (
  state: CockpitUiState,
  action: CockpitUiAction,
): CockpitUiState => {
  switch (action.type) {
    case "creation-busy":
      return { ...state, creationBusy: action.busy };
    case "choose":
      return launcherActions(action.result).reduce(reduceCockpitUi, state);
    case "command":
      return applyCommand(state, action);
    case "focus":
      return focusOn(state, action.sessionId);
    case "list":
      return { ...state, list: reducePortfolioList(state.list, action.action) };
    case "notice":
      return { ...state, notice: action.notice ?? "" };
    case "overlay":
      return action.overlay === undefined
        ? withoutOverlay(state)
        : { ...state, overlay: action.overlay };
    case "reconcile":
      return reconcile(state, action.ids);
    case "show-group":
      return showGroup(state, action.group);
    case "view":
      return showView(state, action.view);
  }
};

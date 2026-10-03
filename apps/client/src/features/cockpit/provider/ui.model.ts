import {
  emptySelection,
  type LifecycleAction,
  moveSelection,
  reconcileSelection,
  type TriageSelection,
} from "@maiaos/client-core/cockpit";
import type { CommandContext, CommandId } from "@maiaos/client-core/commands";

export type CockpitOverlay =
  | {
      readonly action: LifecycleAction;
      readonly kind: "lifecycle";
      readonly sessionId: string;
    }
  | { readonly kind: "bulk" }
  /** Stop, resume or archive one Session after a confirmation. */
  | { readonly kind: "help" }
  | { readonly kind: "launcher" }
  /** `text` carries a task typed into the command dock. */
  | { readonly kind: "new"; readonly text?: string };

/**
 * Presentation state the URL does not hold: the open overlay, the selected
 * row and a short notice. Where a person is (the view, the open Session,
 * search, filter and page) lives in the route.
 */
export type CockpitUiState = {
  /** A batch is running; the creation sheet stays open until it settles. */
  readonly creationBusy?: boolean;
  /** Bumped when keyboard focus should move to the selected row. */
  readonly focusRequest: number;
  /** A short status, for example why a key changed nothing. */
  readonly notice?: string;
  readonly overlay?: CockpitOverlay;
  readonly selection: TriageSelection;
};

export type CockpitUiAction =
  | { readonly busy: boolean; readonly type: "creation-busy" }
  | {
      readonly command: CommandId;
      /** The visible rows, in display order. */
      readonly ids: readonly string[];
      /** The Session the page shows, if it shows one. */
      readonly sessionId?: string;
      readonly type: "command";
      readonly unavailable?: string;
    }
  | { readonly ids: readonly string[]; readonly type: "reconcile" }
  | { readonly notice?: string; readonly type: "notice" }
  | { readonly overlay?: CockpitOverlay; readonly type: "overlay" }
  | { readonly sessionId: string; readonly type: "select" };

export const initialCockpitUi: CockpitUiState = {
  focusRequest: 0,
  selection: emptySelection,
};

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
  // List keys act on the page: focus inside it, or nothing focused.
  return press.surface === "work" || press.nowhere ? "list" : "editor";
};

const withoutOverlay = ({
  overlay: _overlay,
  ...state
}: CockpitUiState): CockpitUiState => state;

/** A lifecycle key acts on the open Session, else on the selected row. */
const lifecycleTarget = (
  state: CockpitUiState,
  action: Extract<CockpitUiAction, { type: "command" }>,
  lifecycle: LifecycleAction,
) => {
  const sessionId =
    action.sessionId ??
    reconcileSelection(action.ids, state.selection).selectedId;
  return sessionId === undefined
    ? state
    : {
        ...state,
        overlay: { action: lifecycle, kind: "lifecycle" as const, sessionId },
      };
};

const OVERLAYS = new Map<CommandId, CockpitOverlay>([
  ["help.toggle", { kind: "help" }],
  ["launcher.open", { kind: "launcher" }],
  ["session.bulkCreate", { kind: "bulk" }],
  ["session.new", { kind: "new" }],
]);

/** Commands that change presentation; navigation and Node actions run elsewhere. */
const presentationCommand = (
  state: CockpitUiState,
  action: Extract<CockpitUiAction, { type: "command" }>,
): CockpitUiState => {
  const { command, ids } = action;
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
  if (command === "session.stop") return lifecycleTarget(state, action, "stop");
  if (command === "session.archive")
    return lifecycleTarget(state, action, "archive");
  if (command === "overlay.close") return withoutOverlay(state);
  return state;
};

const applyCommand = (
  state: CockpitUiState,
  action: Extract<CockpitUiAction, { type: "command" }>,
): CockpitUiState => {
  if (action.unavailable !== undefined)
    return { ...state, notice: action.unavailable };
  const { notice: _notice, ...next } = presentationCommand(state, action);
  return next;
};

const reconcile = (state: CockpitUiState, ids: readonly string[]) => {
  const selection = reconcileSelection(ids, state.selection);
  return selection.selectedId === state.selection.selectedId &&
    selection.position === state.selection.position
    ? state
    : { ...state, selection };
};

const BUSY_NOTICE = "Creating Sessions. This closes when every one settles.";

/** While a batch runs, nothing may close or replace its sheet. */
const changesOverlay = (action: CockpitUiAction): boolean =>
  action.type === "overlay" ||
  (action.type === "command" &&
    (OVERLAYS.has(action.command) || action.command === "overlay.close"));

const reduceAction = (
  state: CockpitUiState,
  action: CockpitUiAction,
): CockpitUiState => {
  switch (action.type) {
    case "command":
      return applyCommand(state, action);
    case "creation-busy":
      return { ...state, creationBusy: action.busy };
    case "notice":
      return { ...state, notice: action.notice ?? "" };
    case "overlay":
      return action.overlay === undefined
        ? withoutOverlay(state)
        : { ...state, overlay: action.overlay };
    case "reconcile":
      return reconcile(state, action.ids);
    case "select":
      return {
        ...withoutOverlay(state),
        selection: {
          position: state.selection.position,
          selectedId: action.sessionId,
        },
      };
  }
};

export const reduceCockpitUi = (
  state: CockpitUiState,
  action: CockpitUiAction,
): CockpitUiState =>
  state.creationBusy === true && changesOverlay(action)
    ? { ...state, notice: BUSY_NOTICE }
    : reduceAction(state, action);

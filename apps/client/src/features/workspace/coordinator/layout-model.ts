export type CoordinatorDensity = "compact" | "wide";
export type InspectorTabId = "project" | "workspace";

export type CoordinatorChromeState = {
  readonly inspectorOpen: boolean;
  readonly inspectorSection: "automations" | "details";
  readonly inspectorTab: InspectorTabId;
  readonly sidebarOpen: boolean;
  /**
   * The voice coordinator shows beside the cockpit (wide) or over it
   * (compact); closed, it stays mounted so a voice Session survives.
   */
  readonly voiceOpen: boolean;
};

type CoordinatorChromeAction =
  | {
      readonly section: "automations" | "details";
      readonly type: "set-inspector-section";
    }
  | { readonly tab: InspectorTabId; readonly type: "set-inspector-tab" }
  | { readonly type: "close-drawers" }
  | { readonly type: "toggle-inspector" }
  | { readonly type: "toggle-sidebar" }
  | { readonly type: "toggle-voice" };

export const COORDINATOR_WIDE_MIN_WIDTH = 1200;

export const projectCoordinatorDensity = (width: number): CoordinatorDensity =>
  width >= COORDINATOR_WIDE_MIN_WIDTH ? "wide" : "compact";

export const createCoordinatorChromeState = (
  _density: CoordinatorDensity,
): CoordinatorChromeState => ({
  inspectorOpen: false,
  inspectorSection: "details",
  inspectorTab: "project",
  sidebarOpen: false,
  voiceOpen: false,
});

export const reduceCoordinatorChrome = (
  state: CoordinatorChromeState,
  action: CoordinatorChromeAction,
): CoordinatorChromeState => {
  if (action.type === "toggle-voice")
    return {
      ...state,
      inspectorOpen: false,
      sidebarOpen: false,
      voiceOpen: !state.voiceOpen,
    };
  if (action.type === "close-drawers")
    return { ...state, inspectorOpen: false, sidebarOpen: false };
  return reduceDrawers(state, action);
};

const reduceDrawers = (
  state: CoordinatorChromeState,
  action: Exclude<
    CoordinatorChromeAction,
    { readonly type: "close-drawers" | "toggle-voice" }
  >,
): CoordinatorChromeState => {
  if (action.type === "set-inspector-section")
    return { ...state, inspectorSection: action.section };
  if (action.type === "toggle-sidebar")
    return {
      ...state,
      inspectorOpen: false,
      sidebarOpen: !state.sidebarOpen,
    };
  if (action.type === "toggle-inspector")
    return {
      ...state,
      inspectorOpen: !state.inspectorOpen,
      sidebarOpen: false,
    };
  return {
    ...state,
    inspectorOpen: true,
    inspectorTab: action.tab,
    sidebarOpen: false,
  };
};

/** The cockpit fills the shell, so Projects is a drawer at every width. */
export const coordinatorSidebarVisible = (
  _density: CoordinatorDensity,
  state: CoordinatorChromeState,
): boolean => state.sidebarOpen;

export const coordinatorInspectorVisible = (
  _density: CoordinatorDensity,
  state: CoordinatorChromeState,
): boolean => state.inspectorOpen;

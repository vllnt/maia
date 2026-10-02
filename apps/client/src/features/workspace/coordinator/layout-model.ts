export type CoordinatorDensity = "compact" | "wide";
export type InspectorTabId = "project" | "workspace";

export type CoordinatorChromeState = {
  readonly inspectorOpen: boolean;
  readonly inspectorSection: "automations" | "details";
  readonly inspectorTab: InspectorTabId;
  readonly sidebarOpen: boolean;
  /** The work panel fills the shell; the chat stays mounted behind it. */
  readonly workMaximized: boolean;
  /** Compact layouts show the work panel as a full-screen sheet. */
  readonly workOpen: boolean;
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
  | { readonly type: "toggle-work" }
  | { readonly type: "toggle-work-maximized" };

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
  workMaximized: false,
  workOpen: false,
});

const reduceWork = (
  state: CoordinatorChromeState,
  type: "toggle-work" | "toggle-work-maximized",
): CoordinatorChromeState =>
  type === "toggle-work"
    ? {
        ...state,
        inspectorOpen: false,
        sidebarOpen: false,
        workOpen: !state.workOpen,
      }
    : { ...state, workMaximized: !state.workMaximized };

export const reduceCoordinatorChrome = (
  state: CoordinatorChromeState,
  action: CoordinatorChromeAction,
): CoordinatorChromeState => {
  if (action.type === "toggle-work" || action.type === "toggle-work-maximized")
    return reduceWork(state, action.type);
  if (action.type === "close-drawers")
    return {
      ...state,
      inspectorOpen: false,
      sidebarOpen: false,
      workOpen: false,
    };
  return reduceDrawers(state, action);
};

const reduceDrawers = (
  state: CoordinatorChromeState,
  action: Exclude<
    CoordinatorChromeAction,
    { readonly type: "close-drawers" | "toggle-work" | "toggle-work-maximized" }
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

export const coordinatorSidebarVisible = (
  density: CoordinatorDensity,
  state: CoordinatorChromeState,
): boolean => density === "wide" || state.sidebarOpen;

export const coordinatorInspectorVisible = (
  _density: CoordinatorDensity,
  state: CoordinatorChromeState,
): boolean => state.inspectorOpen;

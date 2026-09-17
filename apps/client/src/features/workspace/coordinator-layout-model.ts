export type CoordinatorDensity = "compact" | "wide";
export type InspectorTabId = "project" | "workspace";

export type CoordinatorChromeState = {
  readonly inspectorOpen: boolean;
  readonly inspectorSection: "automations" | "details";
  readonly inspectorTab: InspectorTabId;
  readonly sidebarOpen: boolean;
};

export type CoordinatorChromeAction =
  | {
      readonly section: "automations" | "details";
      readonly type: "set-inspector-section";
    }
  | { readonly tab: InspectorTabId; readonly type: "set-inspector-tab" }
  | { readonly type: "close-drawers" }
  | { readonly type: "toggle-inspector" }
  | { readonly type: "toggle-sidebar" };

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
});

export const reduceCoordinatorChrome = (
  state: CoordinatorChromeState,
  action: CoordinatorChromeAction,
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
  if (action.type === "set-inspector-tab")
    return {
      ...state,
      inspectorOpen: true,
      inspectorTab: action.tab,
      sidebarOpen: false,
    };
  return { ...state, inspectorOpen: false, sidebarOpen: false };
};

export const coordinatorSidebarVisible = (
  density: CoordinatorDensity,
  state: CoordinatorChromeState,
): boolean => density === "wide" || state.sidebarOpen;

export const coordinatorInspectorVisible = (
  density: CoordinatorDensity,
  state: CoordinatorChromeState,
): boolean => density === "wide" || state.inspectorOpen;

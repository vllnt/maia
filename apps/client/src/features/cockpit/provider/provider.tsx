import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";

import type {
  Cockpit,
  CockpitClient,
  CockpitState,
  LauncherResult,
} from "@maiaos/client-core/cockpit";
import {
  type AppRoute,
  parentRoute,
  type RouteContext,
} from "@maiaos/client-core/navigation";
import type { NodeView } from "@maiaos/client-core/node-registry";
import { Option } from "effect";

import { createPlatformCockpit, platformKeyboard } from "../../../platform";
import { type Navigation, useNavigation } from "../../shell";
import { type OnboardingControls, useOnboarding } from "../onboarding";
import type { SessionDetailControls } from "../session";

import { OverlayHost } from "./overlay-host";
import type { CockpitPlatform } from "./platform-port";
import {
  type CommandTargets,
  launcherAvailability,
  type PageKeys,
  runCommand,
} from "./run-command";
import {
  type CockpitUiAction,
  type CockpitUiState,
  initialCockpitUi,
  keyboardContext,
  reduceCockpitUi,
} from "./ui.model";
import { useCockpit } from "./use-cockpit";
import { useKeyboardCommands } from "./use-keyboard-commands";

type Ready = Extract<CockpitPlatform, { availability: "desktop-local" }>;

/** What every page reads: the one cockpit, its UI state and navigation. */
export type CockpitContextValue = {
  readonly client?: CockpitClient;
  readonly cockpit?: Cockpit;
  /** The Session detail's keyboard actions, while the page shows it. */
  readonly controlsRef: RefObject<SessionDetailControls | undefined>;
  readonly dispatch: (action: CockpitUiAction) => void;
  readonly navigation: Navigation;
  readonly nodes: readonly NodeView[];
  readonly onboarding?: OnboardingControls;
  /** Where the header's back arrow leads when there is no history. */
  readonly parentOf: (route: AppRoute) => AppRoute;
  readonly platform: CockpitPlatform;
  /** The open page registers its rows, search and paging for the keyboard. */
  readonly registerPage: (keys: PageKeys) => void;
  readonly state?: CockpitState;
  readonly ui: CockpitUiState;
};

const CockpitContext = createContext<CockpitContextValue | undefined>(
  undefined,
);

/** The one cockpit the routes share. */
export const useCockpitContext = (): CockpitContextValue => {
  const value = useContext(CockpitContext);
  if (value === undefined)
    throw new Error("A page rendered outside the CockpitProvider.");
  return value;
};

const HOME: PageKeys = { ids: [], route: { name: "home" } };

const routeContext = (state?: CockpitState): RouteContext => ({
  projectOf: (sessionId) =>
    Option.fromNullishOr(state?.index.sessions.get(sessionId)?.projectId),
  workspacesOf: (projectId) =>
    state?.index.projects.get(projectId)?.workspaceIds ?? [],
});

/** Opens a launcher result by its route; commands run like their keys. */
const chooseResult = (
  targets: CommandTargets,
  result: LauncherResult,
): void => {
  targets.dispatch({ type: "overlay" });
  if (result.kind === "command") {
    runCommand(targets, result.commandId);
    return;
  }
  if (result.kind === "session") {
    targets.dispatch({ sessionId: result.sessionId, type: "select" });
    targets.navigate.go({ name: "session", sessionId: result.sessionId });
    return;
  }
  targets.navigate.go(
    result.kind === "workspace"
      ? { name: "workspace", workspaceId: result.workspaceId }
      : { name: "project", projectId: result.projectId },
  );
};

type KeyboardInput = {
  readonly controlsRef: RefObject<SessionDetailControls | undefined>;
  readonly dispatch: (action: CockpitUiAction) => void;
  readonly keys: PageKeys;
  readonly navigation: Navigation;
  readonly parentOf: (route: AppRoute) => AppRoute;
  readonly ui: CockpitUiState;
};

/** The command targets of the open page, and the keyboard bound to them. */
const useCommandTargets = (input: KeyboardInput) => {
  const { controlsRef, dispatch, keys, navigation, parentOf, ui } = input;
  const targets: CommandTargets = {
    controls: controlsRef,
    dispatch,
    keys,
    navigate: {
      back: () => {
        navigation.back(parentOf(keys.route));
      },
      forward: navigation.forward,
      go: navigation.go,
    },
    ...(ui.selection.selectedId === undefined
      ? {}
      : { selectedId: ui.selection.selectedId }),
  };
  const keymap = useKeyboardCommands(
    platformKeyboard,
    (press) => keyboardContext(ui, press),
    (command, press) => runCommand(targets, command, press),
  );
  return { keymap, targets };
};

function Overlays({
  input,
  platform,
  value,
}: {
  readonly input: KeyboardInput;
  readonly platform: Ready;
  readonly value: CockpitContextValue;
}) {
  const { keymap, targets } = useCommandTargets(input);
  if (value.state === undefined) return null;
  return (
    <OverlayHost
      available={launcherAvailability(targets)}
      client={platform.client}
      {...(value.cockpit === undefined ? {} : { cockpit: value.cockpit })}
      dispatch={value.dispatch}
      keymap={keymap}
      mac={platformKeyboard.mac}
      onChoose={(result) => {
        chooseResult(targets, result);
      }}
      onNotice={(notice) => {
        value.dispatch({ notice, type: "notice" });
      }}
      {...(input.keys.projectId === undefined
        ? {}
        : { projectId: input.keys.projectId })}
      state={value.state}
      ui={value.ui}
    />
  );
}

/**
 * Mounts one cockpit for the Node above every route, so moving between
 * pages never reloads the portfolio. It owns overlays and the keyboard; the
 * URL owns where a person is.
 */
export function CockpitProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const platform = useMemo(() => createPlatformCockpit(), []);
  const client =
    platform.availability === "desktop-local" ? platform.client : undefined;
  const { cockpit, nodes, state } = useCockpit(platform);
  const onboarding = useOnboarding(client);
  const [ui, dispatch] = useReducer(reduceCockpitUi, initialCockpitUi);
  const [keys, setKeys] = useState<PageKeys>(HOME);
  const controlsRef = useRef<SessionDetailControls>(undefined);
  const navigation = useNavigation();
  const registerPage = useCallback((next: PageKeys) => {
    setKeys(next);
    // A page with no rows yet (still measuring) keeps the selection, so
    // coming back to a list returns to the row a person left.
    if (next.ids.length > 0) dispatch({ ids: next.ids, type: "reconcile" });
  }, []);
  const parentOf = useCallback(
    (route: AppRoute) => parentRoute(route, routeContext(state)),
    [state],
  );
  const value = useMemo<CockpitContextValue>(
    () => ({
      ...(client === undefined ? {} : { client }),
      ...(cockpit === undefined ? {} : { cockpit }),
      controlsRef,
      dispatch,
      navigation,
      nodes,
      ...(onboarding === undefined ? {} : { onboarding }),
      parentOf,
      platform,
      registerPage,
      ...(state === undefined ? {} : { state }),
      ui,
    }),
    [
      client,
      cockpit,
      navigation,
      nodes,
      onboarding,
      parentOf,
      platform,
      registerPage,
      state,
      ui,
    ],
  );
  const input = { controlsRef, dispatch, keys, navigation, parentOf, ui };
  return (
    <CockpitContext.Provider value={value}>
      {children}
      {platform.availability === "desktop-local" ? (
        <Overlays input={input} platform={platform} value={value} />
      ) : undefined}
    </CockpitContext.Provider>
  );
}

/**
 * Registers the open page's rows, search and paging with the keyboard while
 * the page shows, and keeps the selection on rows it still shows. Pass a
 * memoized `ids` array and `route` so typing does not re-register them.
 */
export const usePageKeys = ({
  filterRef,
  ids,
  nextPage,
  open,
  previousPage,
  projectId,
  route,
  sessionId,
  sessionRows,
}: PageKeys): void => {
  const { registerPage } = useCockpitContext();
  useEffect(() => {
    registerPage({
      ...(filterRef === undefined ? {} : { filterRef }),
      ids,
      ...(nextPage === undefined ? {} : { nextPage }),
      ...(open === undefined ? {} : { open }),
      ...(previousPage === undefined ? {} : { previousPage }),
      ...(projectId === undefined ? {} : { projectId }),
      route,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(sessionRows === undefined ? {} : { sessionRows }),
    });
  }, [
    filterRef,
    ids,
    nextPage,
    open,
    previousPage,
    projectId,
    registerPage,
    route,
    sessionId,
    sessionRows,
  ]);
};

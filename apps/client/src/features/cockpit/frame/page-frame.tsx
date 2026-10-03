import type { AppRoute } from "@maiaos/client-core/navigation";
import { Text } from "@tamagui/core";
import type { ReactNode } from "react";

import { IconButton } from "../../../ui/atoms";
import { AppShell } from "../../shell";
import { TaskDock } from "../lists";
import { useCockpitContext } from "../provider";

import {
  coverageNotice,
  nodeFilterNotice,
  type Scope,
  TOP_LEVEL,
} from "./model";
import { QuickNav } from "./quick-nav";
import { ScopeSwitcher } from "./scope-switcher";

type Props = {
  /** Contextual actions before search and settings. */
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  /** The command dock; omit for the task dock, `null` for none. */
  readonly dock?: ReactNode;
  /** Whether the quick navigation shows; detail pages leave it out. */
  readonly nav?: boolean;
  /** The page's own route; pages below another show a back arrow. */
  readonly route: AppRoute;
  /** On top-level pages, the scope the switcher shows. */
  readonly scope?: Scope;
  /** Hides the title where the scope switcher already names the page. */
  readonly showTitle?: boolean;
  readonly title: string;
  /** Beside the title, such as a Session's status. */
  readonly titleAccessory?: ReactNode;
};

/** The scope switcher on a top-level page, else the back arrow. */
function Leading({ route, scope }: Pick<Props, "route" | "scope">) {
  const { navigation, parentOf, state } = useCockpitContext();
  if (TOP_LEVEL.has(route.name) && scope !== undefined)
    return (
      <ScopeSwitcher
        {...(state === undefined ? {} : { index: state.index })}
        onChoose={(next) => {
          navigation.go(next);
        }}
        scope={scope}
      />
    );
  return (
    <IconButton
      glyph="arrowLeft"
      label="Back"
      onPress={() => {
        navigation.back(parentOf(route));
      }}
      variant="surface"
    />
  );
}

/** Search and settings, after the page's own actions. */
function HeaderActions({ actions, route }: Pick<Props, "actions" | "route">) {
  const { dispatch, navigation } = useCockpitContext();
  return (
    <>
      {actions}
      <IconButton
        glyph="search"
        label="Search"
        onPress={() => {
          dispatch({ overlay: { kind: "launcher" }, type: "overlay" });
        }}
        tooltip="below"
        variant="surface"
      />
      <IconButton
        current={route.name === "settings"}
        glyph="settings"
        label="Settings"
        onPress={() => {
          navigation.go({ name: "settings" });
        }}
        tooltip="below"
        variant="surface"
      />
    </>
  );
}

/** The task dock: typed text opens New Session; empty, it opens voice. */
function DefaultDock() {
  const { dispatch, navigation } = useCockpitContext();
  return (
    <TaskDock
      onNewSession={(text) => {
        dispatch({
          overlay: { kind: "new", ...(text === "" ? {} : { text }) },
          type: "overlay",
        });
      }}
      onVoice={() => {
        navigation.go({ name: "voice" });
      }}
    />
  );
}

/** A short status for the last command, such as a stop's receipt. */
function Notice() {
  const { ui } = useCockpitContext();
  if (ui.notice === undefined || ui.notice === "") return null;
  return (
    <Text
      aria-live="polite"
      color="$mutedForeground"
      fontSize="$meta"
      role="status"
      textAlign="center"
    >
      {ui.notice}
    </Text>
  );
}

/** Says when the lists hold part of the Node, or a Node filter narrows them. */
function CoverageNotice() {
  const { nodeFilter, nodes, state } = useCockpitContext();
  const text =
    nodeFilterNotice(nodeFilter.filter, nodes) ??
    (state === undefined ? undefined : coverageNotice(state));
  if (text === undefined) return null;
  return (
    <Text
      aria-live="polite"
      color="$statusWarningForeground"
      fontSize="$meta"
      role="status"
      textAlign="center"
    >
      {text}
    </Text>
  );
}

/**
 * One page of the cockpit inside the application shell: the scope switcher
 * or back arrow, search and settings, the quick navigation and the dock.
 */
export function CockpitPage({
  actions,
  children,
  dock,
  nav = true,
  route,
  scope,
  showTitle = true,
  title,
  titleAccessory,
}: Props) {
  const { navigation, state } = useCockpitContext();
  return (
    <AppShell
      actions={<HeaderActions actions={actions} route={route} />}
      dock={dock === undefined ? <DefaultDock /> : dock}
      leading={
        <Leading route={route} {...(scope === undefined ? {} : { scope })} />
      }
      nav={
        <>
          <CoverageNotice />
          <Notice />
          {nav ? (
            <QuickNav
              attention={state?.attention.length ?? 0}
              current={route.name}
              onGo={(next) => {
                navigation.go(next);
              }}
            />
          ) : undefined}
        </>
      }
      showTitle={showTitle}
      title={title}
      titleAccessory={titleAccessory}
    >
      {children}
    </AppShell>
  );
}

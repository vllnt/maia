"use client";

import {
  Suspense,
  useEffect,
  useEffectEvent,
  useSyncExternalStore,
} from "react";

import { AgentSettingsSidebar } from "../agents";
import {
  agentsOf,
  appPathOf,
  backToAppHrefOf,
  CommandNotice,
  isAppPath,
  isTextField,
  LAST_APP_PATH_KEY,
  onWindowKeys,
  type PreviewStore,
  readStored,
  type SidebarContext,
  writeStored,
} from "../frame";
import { useReturnTo } from "../navigation";
import { SettingsSidebar } from "../settings";

import { RailRegion } from "./regions";
import { workspaceIdOf } from "./use-frame";

/** Storage sends no change events this frame needs: each render reads it. */
const stopNothing = () => {
  // Nothing to stop.
};
const noSubscription = () => stopNothing;

/** The server stores no page. */
const serverSnapshot = (): string | undefined => {
  return;
};

/**
 * Where "Back to app" leads: the last Workspace page this browser showed
 * (read at render: the page the person left), else the Workspace's home.
 * The server knows no stored page, so the first render matches it.
 */
export const useBackToAppHref = (store: PreviewStore) =>
  backToAppHrefOf(
    useSyncExternalStore(
      noSubscription,
      () => readStored(LAST_APP_PATH_KEY),
      serverSnapshot,
    ),
    workspaceIdOf(store.route, store.data),
  );

/** Remembers each Workspace page the frame shows, for "Back to app". */
export const useRememberAppPath = (segments: readonly string[]) => {
  const path = appPathOf(segments);
  useEffect(() => {
    if (isAppPath(path)) writeStored(LAST_APP_PATH_KEY, path);
  }, [path]);
};

/** A dialog, menu or list box that takes Esc for itself. */
const OPEN_LAYER =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * Esc goes to `href` as the way-back link does (Settings back to the app)
 * when nothing else wants the
 * key: no text field has focus and no dialog, menu or list box is open.
 * The first listener checks for one before any of them sees the key, since
 * they close on that same press.
 */
export const useEscapeTo = (href: string | undefined) => {
  const returnTo = useReturnTo();
  const go = useEffectEvent((to: string) => {
    returnTo(to);
  });
  useEffect(() => {
    if (href === undefined) return;
    let blocked = false;
    return onWindowKeys(
      (event) => {
        blocked =
          event.defaultPrevented ||
          isTextField(event.target) ||
          document.querySelector(OPEN_LAYER) !== null;
      },
      (event) => {
        if (
          event.key !== "Escape" ||
          blocked ||
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        )
          return;
        go(href);
      },
    );
  }, [href]);
};

/**
 * The one sidebar's contents for the page's context: the Workspace rail, the
 * Settings sections or an Agent's settings parts, above what the last
 * command left to say. The sidebar around it
 * (width, resize handle, collapse, drawer) stays; a change of context
 * cross-fades, and not at all under reduced motion.
 */
export const SidebarRegion = ({
  backHref,
  context,
  store,
}: {
  readonly backHref: string;
  readonly context: SidebarContext;
  readonly store: PreviewStore;
}) => (
  <div className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-rail-bg))]">
    <div
      className="min-h-0 flex-1 duration-150 animate-in fade-in-0 motion-reduce:animate-none"
      key={context.kind}
    >
      {context.kind === "settings" ? (
        <SettingsSidebar
          backHref={backHref}
          {...(context.section === undefined
            ? {}
            : { section: context.section })}
        />
      ) : null}
      {context.kind === "agent-settings" ? (
        <Suspense fallback={null}>
          <AgentSettingsSidebar
            agentId={context.agentId}
            agentName={
              agentsOf(store.data).find(({ id }) => id === context.agentId)
                ?.name ?? "Agent"
            }
            workspaceId={context.workspaceId}
          />
        </Suspense>
      ) : null}
      {context.kind === "workspace" ? <RailRegion store={store} /> : null}
    </div>
    <CommandNotice />
  </div>
);

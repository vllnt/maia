"use client";

import {
  createContext,
  type ReactNode,
  use,
  useMemo,
  useSyncExternalStore,
} from "react";

import { useHost } from "../../host";
import {
  LOADING_VIEW,
  makeUpdatesResource,
  type UpdatesView,
} from "../release";

/** The updater's state, followed, and the call that reads it again at once. */
export type UpdatesScopeValue = {
  readonly refresh: () => void;
  readonly view: UpdatesView;
};

const UpdatesScopeContext = createContext<undefined | UpdatesScopeValue>(
  undefined,
);

const loading = () => LOADING_VIEW;

/**
 * Follows `node.update.show` once for the whole app: the sidebar's Node row
 * and the Updates page read from it, so the version never shows in two
 * states, and a Node that restarts gets one retry loop, not two.
 */
export const UpdatesScope = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const { runtime } = useHost();
  const resource = useMemo(() => makeUpdatesResource(runtime), [runtime]);
  const view = useSyncExternalStore(
    resource.subscribe,
    resource.current,
    loading,
  );
  const value = useMemo(
    (): UpdatesScopeValue => ({ refresh: resource.refresh, view }),
    [resource.refresh, view],
  );
  return <UpdatesScopeContext value={value}>{children}</UpdatesScopeContext>;
};

/** The followed updater state; outside `UpdatesScope` is a bug. */
export const useUpdatesScope = (): UpdatesScopeValue => {
  const value = use(UpdatesScopeContext);
  if (value === undefined)
    throw new Error("Render this inside <UpdatesScope>.");
  return value;
};

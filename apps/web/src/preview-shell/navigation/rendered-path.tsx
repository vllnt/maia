"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from "react";

import { usePathname } from "next/navigation";

/**
 * The path the server rendered the page for. A host that serves one HTML
 * file for every `/preview/*` path (the static export) hydrates that file
 * on another path, so the shell renders the rendered path first and the
 * address's own once hydrated, and React never sees two different trees.
 */
const RenderedPath = createContext<string | undefined>(undefined);

/** Names the path the server rendered this page for. */
export const RenderedPathProvider = ({
  children,
  path,
}: {
  readonly children: ReactNode;
  readonly path: string;
}) => <RenderedPath value={path}>{children}</RenderedPath>;

const unsubscribe = () => {
  /* Nothing to stop: hydration ends once. */
};

const subscribeNever = () => unsubscribe;

/** False while React hydrates the server's HTML, true from then on. */
export const useHydrated = (): boolean =>
  useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );

/** The address's path, safe to render while hydrating (see `RenderedPath`). */
export const useShellPath = (): string => {
  const live = usePathname();
  const rendered = useContext(RenderedPath);
  const hydrated = useHydrated();
  return hydrated || rendered === undefined ? live : rendered;
};

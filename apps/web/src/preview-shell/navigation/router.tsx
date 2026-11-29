"use client";

import {
  type ComponentProps,
  createContext,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useSyncExternalStore,
} from "react";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * The shell's one door to the router: new shell code imports these instead
 * of `next/*`, so the router can change in this file alone.
 *
 * The `/preview` tree is one client route tree (D-378): one page renders
 * every screen from the address, so a static export holds it in one HTML
 * file that a host serves for any `/preview/*` path. A move inside that tree
 * changes the address with the History API alone, which Next keeps
 * `usePathname` and `useSearchParams` in step with, and never asks a server
 * for the next page. Any other in-app address goes through Next's router.
 */

const SHELL_ROOT = "/preview";

/** Paths under `/preview` that are pages of their own, outside the shell's tree. */
const OWN_PAGES: ReadonlySet<string> = new Set(["/preview/sign-in"]);

const pathPartOf = (href: string) => href.split(/[?#]/u)[0] ?? "";

/** Whether a path names a screen of the shell's route tree. */
export const isShellPath = (path: string): boolean =>
  !OWN_PAGES.has(path) &&
  (path === SHELL_ROOT || path.startsWith(`${SHELL_ROOT}/`));

/**
 * Whether `href` moves inside the shell's tree from `from`: an absolute
 * path in it, or a query alone (`?panel=settings`) while the shell shows.
 */
export const isShellHref = (href: string, from: string): boolean => {
  if (href.startsWith("?")) return isShellPath(from);
  return (
    href.startsWith("/") &&
    !href.startsWith("//") &&
    isShellPath(pathPartOf(href))
  );
};

/** The History API, the browser's alone: the shell's moves inside its tree. */
const moveInShell = (href: string, mode: "push" | "replace") => {
  if (mode === "push") globalThis.history.pushState(null, "", href);
  else globalThis.history.replaceState(null, "", href);
};

const currentPath = () => globalThis.location.pathname;

type Move = (href: string) => void;

/**
 * Moves to `href` in the shell's tree with the History API, else with
 * Next's router. The move keeps its identity across renders, as Next's
 * router does, so an effect may list it.
 */
const useMove = (mode: "push" | "replace"): Move => {
  const router = useRouter();
  return useCallback(
    (href: string) => {
      if (isShellHref(href, currentPath())) moveInShell(href, mode);
      else if (mode === "push") router.push(href);
      else router.replace(href);
    },
    [mode, router],
  );
};

/** A click the page may take over: the main button, no modifier, no other target. */
const isPlainClick = (event: MouseEvent<HTMLAnchorElement>) =>
  event.button === 0 &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.shiftKey &&
  (event.currentTarget.target === "" || event.currentTarget.target === "_self");

type ShellLinkProps = Omit<ComponentProps<"a">, "href"> & {
  readonly href: string;
  /** Replace the address in place, so Back skips the old one. */
  readonly replace?: boolean;
  /** Accepted for the links written for Next's `Link`; a move in the shell never scrolls the window. */
  readonly scroll?: boolean;
};

/**
 * An in-app link: a plain anchor, so middle-click, a new tab and copying
 * the address work. A plain click on a screen of the shell's tree moves
 * there without loading a page; any other address loads as the browser
 * loads it (a page of its own, such as sign-in, or another site).
 */
export const ShellLink = ({
  children,
  href,
  onClick,
  replace = false,
  scroll: _scroll,
  ...anchor
}: ShellLinkProps) => (
  <a
    {...anchor}
    href={href}
    onClick={(event) => {
      onClick?.(event);
      if (event.defaultPrevented || !isPlainClick(event)) return;
      if (!isShellHref(href, currentPath())) return;
      event.preventDefault();
      moveInShell(href, replace ? "replace" : "push");
    }}
  >
    {children}
  </a>
);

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

/** The path's segments under `/preview`, as the URL spells them; none outside it. */
export const shellSegmentsOf = (path: string): readonly string[] =>
  isShellPath(path)
    ? path.slice(SHELL_ROOT.length).split("/").filter(Boolean)
    : [];

/** The segments under `/preview` of the address in view. */
export const useShellSegments = (): readonly string[] =>
  shellSegmentsOf(useShellPath());

/** One search parameter of the address; `undefined` when absent. */
export const useSearchParameter = (name: string): string | undefined =>
  useSearchParams().get(name) ?? undefined;

/** The address in view: its path and its query, so a change of either shows. */
export const useAddress = (): string => {
  const query = useSearchParams().toString();
  const path = useShellPath();
  return query === "" ? path : `${path}?${query}`;
};

/**
 * Calls `onChange` once the address changes after the first render. It
 * reads the query, so it belongs under a `Suspense` boundary.
 */
export const useAddressChange = (onChange: () => void) => {
  const address = useAddress();
  const changed = useEffectEvent(onChange);
  const seen = useRef(address);
  useEffect(() => {
    if (seen.current === address) return;
    seen.current = address;
    changed();
  }, [address]);
};

/** Goes to an in-app address, as a link click would. */
export const useNavigate = (): Move => useMove("push");

/** Moves to an in-app address in place of this one, so Back skips the old one. */
export const useReplace = (): Move => useMove("replace");

/** The browser's Back and Forward, as its own buttons do. */
export const useHistorySteps = () => ({
  back: () => {
    globalThis.history.back();
  },
  forward: () => {
    globalThis.history.forward();
  },
});

/** `href` with the query and fragment of the address `from`, which a plain move drops. */
export const carryingAddress = (
  href: string,
  from: { readonly hash: string; readonly search: string },
): string => `${href}${from.search}${from.hash}`;

/** How `ShellRedirect` leaves an address: a move inside this page, or a load of the target as a new page. */
export type Redirect = {
  readonly href: string;
  readonly kind: "load" | "move";
};

/**
 * Where `ShellRedirect` sends the address `from`. A carried fragment loads
 * the target as a new page: the router keeps each address it moves to as
 * its own and writes it back once the page renders the move, so a `#code=` the page's
 * session start removed from the address would come back into it. A page
 * loaded at the target removes the code itself, with no router move after.
 */
export const redirectOf = (
  href: string,
  carry: boolean,
  from: { readonly hash: string; readonly search: string },
): Redirect => {
  if (!carry) return { href, kind: "move" };
  return {
    href: carryingAddress(href, from),
    kind: from.hash === "" ? "move" : "load",
  };
};

/** The browser loads `href` as a new page in place of this one, so Back skips this one. */
const loadInPlace = (href: string) => {
  globalThis.location.replace(href);
};

/**
 * Renders nothing and moves to `href` in place of this address once
 * mounted. With `carry`, the move keeps the address's query and fragment,
 * so a `#code=` the page has not redeemed yet survives it (`redirectOf`).
 */
export const ShellRedirect = ({
  carry = false,
  href,
}: {
  readonly carry?: boolean;
  readonly href: string;
}) => {
  const replace = useReplace();
  const moved = useEffectEvent(() => {
    const redirect = redirectOf(href, carry, globalThis.location);
    if (redirect.kind === "load") loadInPlace(redirect.href);
    else replace(redirect.href);
  });
  useEffect(() => {
    moved();
  }, [href]);
  return null;
};

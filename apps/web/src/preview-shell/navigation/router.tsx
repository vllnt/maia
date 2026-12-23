"use client";

import {
  type ComponentProps,
  type MouseEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
} from "react";

import { useRouter, useSearchParams } from "next/navigation";

import {
  addressNow,
  entryNow,
  entryOf,
  goBack,
  keepAddress,
  LAYER_MOVE,
  live,
  moveInShell,
  openOf,
  wentBackTo,
} from "./history";
import { useShellPath } from "./rendered-path";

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
  /**
   * A "Back to" link: when the page under this one is `href`, a click goes
   * back to it, so the page left stays Forward instead of coming back on
   * the next Back. Opened from anywhere else, it moves as any link does.
   */
  readonly back?: boolean;
  readonly href: string;
  /** A link to the address already in view may act there, such as reopening a panel. */
  readonly onCurrent?: () => void;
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
  back = false,
  children,
  href,
  onClick,
  onCurrent,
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
      if (onCurrent !== undefined && href === addressNow()) {
        onCurrent();
        return;
      }
      if (!back || !wentBackTo(href))
        moveInShell(href, replace ? "replace" : "push");
    }}
  >
    {children}
  </a>
);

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

/**
 * Goes to an in-app address as a "Back to" link does (`ShellLink`'s
 * `back`); when the page under is elsewhere, it moves there by `mode`.
 */
export const useReturnTo = (mode: "push" | "replace" = "push"): Move => {
  const move = useMove(mode);
  return useCallback(
    (href: string) => {
      if (!wentBackTo(href)) move(href);
    },
    [move],
  );
};

/**
 * Gives a layer that covers the page (a drawer, a phone sheet) a history
 * entry at the same address while open, so Back, whether the browser's
 * button or a phone's edge swipe, closes the layer and leaves the page
 * under it unchanged. `close` runs when Back or a move to another page
 * (`moveInShell`) leaves the layer out of the entry in view.
 *
 * Open layers share one entry, which lists them: the first pushes it, the
 * next adds its id in place, so one Back closes every open layer. An entry
 * whose listed layers are all shut (Forward or a reload brought it back)
 * becomes this layer's own. A layer closed by its own control takes its id
 * out, and the entry with it once no open layer stays in it; a layer
 * opened while that Back has yet to land waits for it. Openings run as
 * layout effects, before any closing layer's effect reads the entry, so a
 * layer that gives way to another in one render (a pane "+" sends to the
 * bottom sheet) leaves the new one's id in place.
 */
export const useBackCloses = (open: boolean, close: () => void) => {
  const id = useId();
  const closed = useEffectEvent(close);
  // Whether this layer is in the entry: a layer shut from the first render never goes back.
  const held = useRef(false);
  // The address the layers' entry shows, which the page under keeps once the layer closes.
  const shown = useRef("");
  useLayoutEffect(() => {
    if (!open) return;
    const handlePop = () => {
      if (entryNow().layers.includes(id)) return;
      held.current = false;
      keepAddress(shown.current);
      closed();
    };
    const handleMove = () => {
      if (entryNow().layers.includes(id)) shown.current = addressNow();
      else {
        held.current = false;
        closed();
      }
    };
    const add = () => {
      held.current = true;
      shown.current = addressNow();
      const here = entryNow();
      const entry = entryOf({
        from: here.from,
        layers: [...openOf(here.layers, id), id],
      });
      live.layers.add(id);
      if (here.layers.length === 0) globalThis.history.pushState(entry, "");
      else globalThis.history.replaceState(entry, "");
      globalThis.addEventListener("popstate", handlePop);
      globalThis.addEventListener(LAYER_MOVE, handleMove);
    };
    if (live.backPending)
      globalThis.addEventListener("popstate", add, { once: true });
    else add();
    return () => {
      live.layers.delete(id);
      globalThis.removeEventListener("popstate", add);
      globalThis.removeEventListener("popstate", handlePop);
      globalThis.removeEventListener(LAYER_MOVE, handleMove);
    };
  }, [id, open]);
  useEffect(() => {
    if (open || !held.current) return;
    held.current = false;
    // A Back on its way (a move to the address in view sent it) leaves the entry.
    if (live.backPending) return;
    const here = entryNow();
    if (!here.layers.includes(id)) return;
    const layers = openOf(here.layers, id);
    if (layers.length > 0) {
      globalThis.history.replaceState(entryOf({ ...here, layers }), "");
      return;
    }
    const address = addressNow();
    globalThis.addEventListener(
      "popstate",
      () => {
        keepAddress(address);
      },
      { once: true },
    );
    goBack(1);
  }, [id, open]);
};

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

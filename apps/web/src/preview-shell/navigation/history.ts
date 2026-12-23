"use client";

/**
 * What the shell keeps in a history entry it writes, beside Next's own
 * keys: the path of the page under this page (`from`, which a "Back to"
 * link reads), and on an entry open layers added over the page, their ids
 * (`layers`, which keeps its page's `from`). An entry outlives the page
 * that wrote it (Forward, a reload), so an id counts while its layer is open.
 */
type ShellEntry = {
  readonly from?: string;
  readonly layers: readonly string[];
};

const FROM = "maiaFrom";

const LAYERS = "maiaLayers";

export const entryOf = ({ from, layers }: ShellEntry) => ({
  ...(from === undefined ? {} : { [FROM]: from }),
  ...(layers.length === 0 ? {} : { [LAYERS]: layers }),
});

/** The shell's part of the history entry in view; none on an entry it did not write. */
export const entryNow = (): ShellEntry => {
  const state: unknown = globalThis.history.state;
  if (typeof state !== "object" || state === null) return { layers: [] };
  const from: unknown = Reflect.get(state, FROM);
  const layers: unknown = Reflect.get(state, LAYERS);
  return {
    ...(typeof from === "string" ? { from } : {}),
    layers: Array.isArray(layers)
      ? layers.filter((layer): layer is string => typeof layer === "string")
      : [],
  };
};

/**
 * What this page knows and its history entries never hold: the layers open
 * now, and whether a Back the shell sent has yet to land.
 */
export const live = { backPending: false, layers: new Set<string>() };

/** Back can expose the underlying entry's old query until the closing drawer restores its own. */
export const isClosingLayer = () =>
  live.backPending || (live.layers.size > 0 && entryNow().layers.length === 0);

/** The ids of an entry whose layers are open now, leaving out `id`. */
export const openOf = (layers: readonly string[], id?: string) =>
  layers.filter((layer) => layer !== id && live.layers.has(layer));

/** The address in view: its path and its query. */
export const addressNow = () =>
  `${globalThis.location.pathname}${globalThis.location.search}`;

/** What a move from a layer's entry tells the layers (`useBackCloses`). */
export const LAYER_MOVE = "maia-layer-move";

/**
 * Goes back `steps` entries. Until Back lands, a layer that opens waits for
 * it instead of reading the entry Back leaves. A page the back-forward cache
 * (WebKit's) shows again has no Back left to land.
 */
export const goBack = (steps: number) => {
  live.backPending = true;
  const landed = () => {
    live.backPending = false;
    globalThis.removeEventListener("popstate", landed);
    globalThis.removeEventListener("pageshow", shown);
  };
  const shown = (event: PageTransitionEvent) => {
    if (event.persisted) landed();
  };
  globalThis.addEventListener("popstate", landed);
  globalThis.addEventListener("pageshow", shown);
  globalThis.history.go(-steps);
};

/**
 * The History API, the browser's alone: the shell's moves inside its tree.
 * A push records the path it leaves; a push to the address in view
 * replaces it, or goes back past open layers' entry, which closes them, and
 * while a Back is on its way (a second tap) does nothing. On layers' entry,
 * a push takes that entry for the new page, so it never stays under the new
 * page as a step Back that changes nothing, and a replace keeps the layers
 * unless it changes the path; either tells the layers, which close or keep
 * the new address.
 */
export const moveInShell = (href: string, mode: "push" | "replace") => {
  const here = entryNow();
  const path = globalThis.location.pathname;
  const target = new URL(href, globalThis.location.href);
  const layered = here.layers.length > 0;
  const same = `${target.pathname}${target.search}` === addressNow();
  if (mode === "push" && same && live.backPending) return;
  if (mode === "push" && same && openOf(here.layers).length > 0) {
    goBack(1);
    return;
  }
  const keep =
    !layered || same || (mode === "replace" && target.pathname === path);
  if (mode === "push" && !layered && !same)
    globalThis.history.pushState(entryOf({ from: path, layers: [] }), "", href);
  else
    globalThis.history.replaceState(
      // Open layers' entry sits on the page at `path`: a page in its place lies on that page.
      entryOf(keep ? here : { from: path, layers: [] }),
      "",
      href,
    );
  if (layered) globalThis.dispatchEvent(new Event(LAYER_MOVE));
};

/**
 * Goes back to `href` when the page under this one is at its path, past
 * open layers' entry too, and says whether it did. The page keeps its own
 * query, such as the panel tab it showed.
 */
export const wentBackTo = (href: string) => {
  const here = entryNow();
  const path = new URL(href, globalThis.location.href).pathname;
  if (here.from !== path) return false;
  goBack(here.layers.length === 0 ? 1 : 2);
  return true;
};

/**
 * Once Back left open layers' entry for the page under it, the page keeps
 * the address the layers' entry showed last: a tab or a filter picked while
 * a layer was open replaced the layers' entry alone.
 */
export const keepAddress = (address: string) => {
  if (entryNow().layers.length > 0 || address === addressNow()) return;
  const path = new URL(address, globalThis.location.href).pathname;
  if (path === globalThis.location.pathname)
    globalThis.history.replaceState(entryOf(entryNow()), "", address);
};

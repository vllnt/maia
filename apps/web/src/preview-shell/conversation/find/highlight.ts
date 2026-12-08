import type { HistoryMatch } from "./state";

type Occurrence = { readonly end: number; readonly start: number };

export const occurrencesOf = (
  text: string,
  query: string,
): readonly Occurrence[] => {
  if (query === "") return [];
  const literal = query.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return Array.from(
    text.matchAll(new RegExp(literal, "giu")),
    ({ 0: match, index }) => ({
      end: index + match.length,
      start: index,
    }),
  );
};

/** Markdown may hide matches or introduce them. Without an exact text map,
 * use the Node's excerpt as the selected highlight. */
export const selectedOf = (
  source: string,
  rendered: string,
  hit: HistoryMatch,
) =>
  source === rendered
    ? { end: hit.start + hit.match.length, start: hit.start }
    : undefined;

const textNodesOf = (node: Node): readonly Text[] => {
  if (node.nodeType === Node.TEXT_NODE) return [node as Text];
  if (
    node instanceof HTMLElement &&
    node.matches("button, [hidden], [aria-hidden=true]")
  )
    return [];
  return [...node.childNodes].flatMap(textNodesOf);
};

const rangeAt = (nodes: readonly Text[], { end, start }: Occurrence) => {
  let offset = 0;
  const range = document.createRange();
  nodes.some((node) => {
    const next = offset + node.length;
    if (offset <= start && start < next) range.setStart(node, start - offset);
    if (offset < end && end <= next) {
      range.setEnd(node, end - offset);
      return true;
    }
    offset = next;
    return false;
  });
  return range;
};

const addRanges = (name: string, ranges: readonly Range[]) => {
  const registry = globalThis.CSS?.highlights;
  if (registry === undefined || ranges.length === 0) return;
  const highlight = registry.get(name) ?? new Highlight();
  if (name === "maia-find-active") highlight.priority = 1;
  ranges.forEach((range) => highlight.add(range));
  registry.set(name, highlight);
  return () => {
    ranges.forEach((range) => highlight.delete(range));
    if (highlight.size === 0) registry.delete(name);
  };
};

/** The rendered text of a row's history bodies, as text nodes. */
const renderedIn = (element: HTMLElement) => {
  const bodies = element.querySelectorAll<HTMLElement>("[data-history-text]");
  const nodes = [...bodies].flatMap(textNodesOf);
  return { nodes, rendered: nodes.map((node) => node.data).join("") };
};

type Searched = {
  readonly hit?: HistoryMatch;
  readonly query: string;
  readonly source: string;
};

export const highlightIn = (
  element: HTMLElement,
  { hit, query, source }: Searched,
) => {
  const { nodes, rendered } = renderedIn(element);
  const occurrences = source === rendered ? occurrencesOf(source, query) : [];
  const selected =
    hit === undefined ? undefined : selectedOf(source, rendered, hit);
  const active = selected === undefined ? undefined : rangeAt(nodes, selected);
  const clear = addRanges(
    "maia-find",
    occurrences.map((match) => rangeAt(nodes, match)),
  );
  const clearActive =
    active === undefined ? undefined : addRanges("maia-find-active", [active]);
  return {
    active: clearActive === undefined ? undefined : active,
    clear: () => {
      clear?.();
      clearActive?.();
    },
  };
};

export const revealMatch = (row: HTMLElement, active: Range | undefined) => {
  const scroller = row.closest<HTMLElement>("[role=log]");
  if (scroller === null) return;
  const viewport = scroller.getBoundingClientRect();
  const target = active?.getBoundingClientRect() ?? row.getBoundingClientRect();
  scroller.scrollBy({
    top: target.top - viewport.top + (target.height - viewport.height) / 2,
  });
};

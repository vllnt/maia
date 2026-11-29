/** The two faces of a preview: the page running in its frame, or its HTML as text. */
export type PreviewView = "rendered" | "source";

export const PREVIEW_VIEWS: readonly {
  readonly label: string;
  readonly view: PreviewView;
}[] = [
  { label: "Rendered", view: "rendered" },
  { label: "Source", view: "source" },
];

export const isPreviewView = (value: string): value is PreviewView =>
  PREVIEW_VIEWS.some(({ view }) => view === value);

/** Fence words that name HTML less plainly than `html` does. */
const LOOSE = new Set(["htm", "html5", "xhtml"]);

/** An unlabelled block that opens as a whole HTML document. */
const DOCUMENT_START = /^\s*(?:<!doctype\s+html|<html[\s>])/iu;

/**
 * How a fenced block previews, or nothing for a block that holds no HTML. A
 * fence that says `html` shows the page; a fence that looks like HTML
 * without saying so (a looser word, or no word over a whole document) offers
 * the preview with the source showing first, so nothing runs before a person
 * asks.
 */
export const previewViewOf = (
  language: string | undefined,
  code: string,
): PreviewView | undefined => {
  const word = language?.toLowerCase();
  if (word === "html") return "rendered";
  if (word !== undefined && LOOSE.has(word)) return "source";
  return word === undefined && DOCUMENT_START.test(code) ? "source" : undefined;
};

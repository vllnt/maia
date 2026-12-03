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

/** The face a person chose, and the HTML they chose it for. */
export type PreviewChoice = {
  readonly html: string;
  readonly view: PreviewView;
};

/**
 * The face to show for `html`: a person's choice holds for the HTML they
 * made it on and for no other. Changed HTML is a page nobody has opened yet, so it
 * shows its source until a person opens it again (D-442).
 */
export const shownView = (choice: PreviewChoice, html: string): PreviewView =>
  choice.html === html ? choice.view : "source";

/** Fence words that name HTML less plainly than `html` does. */
const LOOSE = new Set(["htm", "html5", "xhtml"]);

/** An unlabelled block that opens as a whole HTML document. */
const DOCUMENT_START = /^\s*(?:<!doctype\s+html|<html[\s>])/iu;

/**
 * Whether a fenced block holds HTML to preview: a fence that says `html` or
 * a looser word for it, or no word over a whole document. Every preview
 * starts on its source and waits for a person to open the page (D-442):
 * the frame's policy stops a page's requests but not WebRTC, so a running
 * page can still send packets to a STUN address it names.
 */
export const previewsAsHtml = (
  language: string | undefined,
  code: string,
): boolean => {
  const word = language?.toLowerCase();
  if (word === "html") return true;
  if (word !== undefined) return LOOSE.has(word);
  return DOCUMENT_START.test(code);
};

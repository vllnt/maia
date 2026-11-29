import { FRAME_META_POLICY } from "./policy";
import { FRAME_NAMES } from "./protocol";

type Names = typeof FRAME_NAMES;

/**
 * The document, as far as the script writes it. `write` is how a browser
 * parses a whole document in place and runs its scripts in order, which is
 * what a preview needs; the frame's script calls it once.
 */
type Page = {
  readonly close: () => void;
  readonly open: () => unknown;
  readonly write: (html: string) => void;
};

/** The height of the frame's document. It reaches the frame as its own source, like `startFrame`. */
export const measureFrame = (): number =>
  Math.max(
    globalThis.document.querySelector("html")?.getBoundingClientRect().height ??
      0,
    globalThis.document.querySelector("body")?.scrollHeight ?? 0,
  );

/**
 * The frame document's whole script. The app serves the document as text, so
 * this function reaches the frame as its own source: it reads its arguments
 * and the frame's globals, and nothing of this module.
 *
 * It starts in a frame with an opaque origin and nowhere else, so a host
 * that loads the document without the sandbox shows nothing. It tells the
 * page that frames it that the script runs, and says so again when that page
 * asks (`hello`), so a page that started listening late still hears it. It
 * takes one `render` message from that page and from no other window, writes
 * that HTML over itself, and from then on reports the document's height. The
 * page learns nothing else, and the frame gets the HTML and nothing else.
 *
 * HTML without a doctype gets one. A fragment then lays out in standards
 * mode, where the document is as tall as its content; in quirks mode the
 * body fills the frame, so the height the frame reports would be the height
 * the page gave it.
 */
export const startFrame = (names: Names, measure: () => number): void => {
  const host = globalThis.parent;
  if (globalThis.origin !== "null" || host === globalThis.self) return;
  const page: Page = globalThis.document;
  const say = (message: object) => {
    host.postMessage(message, "*");
  };
  const report = () => {
    say({ height: measure(), type: names.height });
  };
  const hear = (event: MessageEvent<unknown>) => {
    const data = event.data;
    if (event.source !== host || typeof data !== "object" || data === null)
      return;
    if (!("type" in data)) return;
    if (data.type === names.hello) say({ type: names.ready });
    if (data.type !== names.render) return;
    if (!("html" in data) || typeof data.html !== "string") return;
    globalThis.removeEventListener("message", hear);
    page.open();
    const doctype = /^\s*<!doctype/iu.test(data.html) ? "" : "<!doctype html>";
    page.write(`${doctype}${data.html}`);
    page.close();
    const root = globalThis.document.querySelector("html");
    if (root !== null) new ResizeObserver(report).observe(root);
    report();
  };
  globalThis.addEventListener("message", hear);
  say({ type: names.ready });
};

const HEAD = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_META_POLICY}"><title>Preview</title>`;

const SCRIPT = `(${startFrame.toString()})(${JSON.stringify(FRAME_NAMES)},${measureFrame.toString()})`;

/**
 * The frame document: the policy, and the script that waits for the HTML.
 * It holds nothing of the app and nothing of any Session, so every preview
 * loads the same bytes.
 */
export const FRAME_DOCUMENT = `<!doctype html><html lang="en"><head>${HEAD}</head><body><script>${SCRIPT}</script></body></html>`;

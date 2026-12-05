import { FRAME_META_POLICY, FRAME_SANDBOX } from "./policy";
import { FRAME_NAMES } from "./protocol";

/** What the frame document's script starts with: the message names, how every page starts, and the page's sandbox. */
type Setup = {
  readonly names: typeof FRAME_NAMES;
  readonly pageStart: string;
  readonly sandbox: string;
};

/** The height of a page's document. It reaches the page as its own source, like `reportHeight`. */
export const measureFrame = (): number =>
  Math.max(
    globalThis.document.querySelector("html")?.getBoundingClientRect().height ??
      0,
    globalThis.document.querySelector("body")?.scrollHeight ?? 0,
  );

/**
 * The script every previewed page starts with. It reaches the page as its
 * own source. It takes itself out of the page, then tells the frame around
 * the page how tall the page is: once the browser has read the whole page,
 * which needs no drawing and so happens while another page keeps the browser
 * busy, and each time the page's size changes. A page can say any number in
 * its place; the preview keeps what it hears inside its bounds.
 */
export const reportHeight = (measure: () => number): void => {
  const report = () => {
    globalThis.parent.postMessage(measure(), "*");
  };
  globalThis.document.currentScript?.remove();
  globalThis.addEventListener("DOMContentLoaded", report);
  const root = globalThis.document.querySelector("html");
  if (root !== null) new ResizeObserver(report).observe(root);
};

/**
 * How every previewed page starts: a doctype, then `reportHeight`. With the
 * doctype a fragment lays out in standards mode, where the document is as
 * tall as its content; in quirks mode the body fills the frame, so the
 * height the page reports would be the height the preview gave it.
 */
export const PAGE_START = `<!doctype html><script>(${reportHeight.toString()})(${measureFrame.toString()})</script>`;

/**
 * The frame a page runs in, inside the frame document; it reaches that
 * document as its own source. The frame document stays as the app wrote it,
 * so its policy (`frame-src 'none'`) governs where this frame may go:
 * nowhere. A page that sends its frame to an address makes no request, and
 * `onLeft` hears of it: the policy reports each move it stops, and a frame
 * that loads twice shows something other than the page.
 */
export const pageFrame = (
  sandbox: string,
  onLeft: () => void,
): HTMLIFrameElement => {
  const inner = globalThis.document.createElement("iframe");
  const watchNext = () => {
    inner.addEventListener("load", onLeft);
  };
  inner.setAttribute("sandbox", sandbox);
  inner.referrerPolicy = "no-referrer";
  inner.title = "Page";
  inner.addEventListener("load", watchNext, { once: true });
  globalThis.addEventListener("securitypolicyviolation", onLeft);
  return inner;
};

/**
 * The frame document's whole script. The app serves the document as text, so
 * this function reaches the frame as its own source: it reads its arguments
 * and the frame's globals, and nothing of this module.
 *
 * It starts in a frame with an opaque origin and nowhere else, so a host
 * that loads the document without the sandbox shows nothing. It tells the
 * page that frames it that the script runs, and says so again when that page
 * asks (`hello`), so a page that started listening late still hears it. It
 * takes one `render` message from that page and from no other window, and
 * puts that HTML in a sandboxed frame of its own (`pageFrame`), which fills
 * this document. A `render` that says `scripts: false` gets a frame with an
 * empty sandbox, which runs no script, and the page starts with the doctype
 * alone. It tells the app when the page `left`, and from the page it passes
 * on a height and nothing else.
 */
export const startFrame = (
  { names, pageStart, sandbox }: Setup,
  makeFrame: typeof pageFrame,
): void => {
  const host = globalThis.parent;
  if (globalThis.origin !== "null" || host === globalThis.self) return;
  const say = (message: object) => {
    host.postMessage(message, "*");
  };
  const inner = makeFrame(sandbox, () => {
    say({ type: names.left });
  });
  const hearPage = (data: unknown) => {
    if (typeof data === "number") say({ height: data, type: names.height });
  };
  const hear = ({ data, source }: MessageEvent<unknown>) => {
    if (inner.isConnected && source === inner.contentWindow) hearPage(data);
    if (source !== host || typeof data !== "object" || data === null) return;
    if (!("type" in data)) return;
    if (data.type === names.hello) say({ type: names.ready });
    if (data.type !== names.render || inner.isConnected) return;
    if (!("html" in data) || typeof data.html !== "string") return;
    const scripts = !("scripts" in data) || data.scripts !== false;
    if (!scripts) inner.setAttribute("sandbox", "");
    inner.srcdoc = `${scripts ? pageStart : "<!doctype html>"}${data.html}`;
    globalThis.document.body.append(inner);
  };
  globalThis.addEventListener("message", hear);
  say({ type: names.ready });
};

/** The page's frame fills the frame document, which shows nothing of its own. */
const STYLE =
  "html,body{height:100%;margin:0;overflow:hidden}iframe{border:0;display:block;height:100%;width:100%}";

const HEAD = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_META_POLICY}"><title>Preview</title><style>${STYLE}</style>`;

/** A value as script source inside a `<script>` element: no `<` of it can end the element. */
const embedded = (value: Setup) =>
  JSON.stringify(value).replaceAll("<", "\\u003c");

const SCRIPT = `(${startFrame.toString()})(${embedded({ names: FRAME_NAMES, pageStart: PAGE_START, sandbox: FRAME_SANDBOX })},${pageFrame.toString()})`;

/**
 * The frame document: the policy, and the script that waits for the HTML.
 * It holds nothing of the app and nothing of any Session, so every preview
 * loads the same bytes.
 */
export const FRAME_DOCUMENT = `<!doctype html><html lang="en"><head>${HEAD}</head><body><script>${SCRIPT}</script></body></html>`;

/**
 * Where the preview frame's document lives and what it may do. This module
 * imports nothing: `next.config.ts` reads it to send the frame's headers, and
 * the frame element reads it for its `sandbox` attribute.
 */

/**
 * The frame document's address on the app's own origin: a file under
 * `public/`, so the standalone server and a static export serve the same
 * bytes (`document.test.ts` pins them to `FRAME_DOCUMENT`).
 */
export const FRAME_PATH = "/html-preview/frame.html";

/** The page a preview opens in a new tab: the same sandboxed frame, alone on the page. */
export const WINDOW_PATH = "/html-preview";

/**
 * The frame's whole sandbox: scripts and nothing else. Without
 * `allow-same-origin` the document gets an opaque origin, so it reads no
 * cookie, no storage and nothing of the page around it; without the other
 * tokens it opens no window, sends no form, shows no modal and moves no
 * other page.
 */
export const FRAME_SANDBOX = "allow-scripts";

/**
 * What the frame document and the page inside it may load: inline scripts
 * and styles, and images, media and fonts carried as data. The page runs in
 * a `srcdoc` frame of the frame document and inherits these rules, so
 * `connect-src 'none'` stops its `fetch`, sockets and beacons, and
 * `default-src 'none'` stops every remote script, style and image.
 * `frame-src 'none'` is the frame document's rule over the page's frame: the
 * page cannot send that frame to any address, so its own navigation makes no
 * request either (`e2e/shell/html-preview-pages/html-preview/sandbox.spec.ts` pins this in a browser).
 * No rule here holds WebRTC: an opened page can send UDP to a STUN or TURN
 * address it names, so a preview waits for a person to open it (D-442).
 */
const CONTENT_RULES = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
];

/** The content rules as the document's own `<meta>` policy, for a host that sends it without headers. */
export const FRAME_META_POLICY = CONTENT_RULES.join("; ");

/**
 * The policy the app sends with the frame document. The two rules a `<meta>`
 * cannot carry come here: the app's own pages alone may frame it, and the
 * sandbox holds whoever loads it, so its address opened as a page of its own
 * still gets an opaque origin.
 */
export const FRAME_POLICY = [
  ...CONTENT_RULES,
  "frame-ancestors 'self'",
  `sandbox ${FRAME_SANDBOX}`,
].join("; ");

/**
 * The headers of the frame document that differ from every other route's:
 * its own policy, framing by the app alone, and no opener group to keep, as
 * a sandboxed document shares none.
 */
export const FRAME_HEADERS = [
  { key: "Content-Security-Policy", value: FRAME_POLICY },
  { key: "Cross-Origin-Opener-Policy", value: "unsafe-none" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
];

import { FRAME_DOCUMENT } from "../../../src/html-preview";

/** The same bytes for every preview, so the build writes the document once and an export keeps it as a file. */
export const dynamic = "force-static";

/**
 * `/html-preview/frame.html`: the static document every preview frame loads.
 * `next.config.ts` sends its policy (`FRAME_HEADERS`); the document repeats
 * the content rules in a `<meta>` for a host that serves it without headers.
 */
export const GET = () =>
  new Response(FRAME_DOCUMENT, {
    headers: new Headers([["content-type", "text/html; charset=utf-8"]]),
  });

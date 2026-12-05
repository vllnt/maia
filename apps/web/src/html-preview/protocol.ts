import { Option, Schema } from "effect";

/**
 * The messages of a preview. The frame speaks three (`ready`, `height`, and
 * `left` when its page tried to go elsewhere) and hears two (`hello`, which
 * asks it to say `ready` again, and `render`); a preview opened in a new tab
 * asks its opener for the HTML (`windowReady`) and hears it once
 * (`windowHtml`).
 */
export const MESSAGE = {
  height: "maia.html-preview.height",
  hello: "maia.html-preview.hello",
  left: "maia.html-preview.left",
  ready: "maia.html-preview.ready",
  render: "maia.html-preview.render",
  windowHtml: "maia.html-preview.window-html",
  windowReady: "maia.html-preview.window-ready",
} as const;

/** The names the frame document's script speaks. */
export const FRAME_NAMES = {
  height: MESSAGE.height,
  hello: MESSAGE.hello,
  left: MESSAGE.left,
  ready: MESSAGE.ready,
  render: MESSAGE.render,
} as const;

/** What a frame may tell the page: that its script runs, how tall its page is, or that its page tried to leave. */
export type FrameMessage =
  | { readonly height: number; readonly type: typeof MESSAGE.height }
  | { readonly type: typeof MESSAGE.left }
  | { readonly type: typeof MESSAGE.ready };

const STRICT = { onExcessProperty: "error" } as const;

const decodeFrameMessage = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ type: Schema.Literal(MESSAGE.ready) }),
    Schema.Struct({ type: Schema.Literal(MESSAGE.left) }),
    Schema.Struct({
      height: Schema.Finite,
      type: Schema.Literal(MESSAGE.height),
    }),
  ]),
);

const decodeWindowReady = Schema.decodeUnknownOption(
  Schema.Struct({ type: Schema.Literal(MESSAGE.windowReady) }),
);

const decodeWindowHtml = Schema.decodeUnknownOption(
  Schema.Struct({
    html: Schema.String,
    type: Schema.Literal(MESSAGE.windowHtml),
  }),
);

/** A browser `message` event, as far as a preview reads it. */
export type Posted = {
  readonly data: unknown;
  readonly origin: string;
  readonly source: unknown;
};

/**
 * The frame's message in an event, or nothing: the event must come from the
 * frame's own window and carry one of the three shapes, with no other field. The frame's
 * origin is opaque, so its window is the one thing that names it.
 */
export const frameMessageOf = (
  event: Posted,
  frameWindow: unknown,
): Option.Option<FrameMessage> =>
  frameWindow === null ||
  frameWindow === undefined ||
  event.source !== frameWindow
    ? Option.none()
    : decodeFrameMessage(event.data, STRICT);

/** Whether an event is a tab this page opened, on the app's own origin, asking for its HTML. */
export const isWindowReady = (
  event: Posted,
  opened: unknown,
  appOrigin: string,
): boolean =>
  event.source === opened &&
  event.origin === appOrigin &&
  Option.isSome(decodeWindowReady(event.data, STRICT));

/** The HTML an opener hands its tab, or nothing: the opener alone, on the app's own origin, may send it. */
export const windowHtmlOf = (
  event: Posted,
  opener: unknown,
  appOrigin: string,
): Option.Option<string> =>
  opener === null ||
  opener === undefined ||
  event.source !== opener ||
  event.origin !== appOrigin
    ? Option.none()
    : Option.map(decodeWindowHtml(event.data, STRICT), ({ html }) => html);

/** The frame's height in the transcript: what it starts at, the least it shows and the cap a tall page scrolls under. */
export const HEIGHT = { cap: 480, initial: 160, least: 64 } as const;

/** A height the frame reports, as whole pixels inside the least and the cap. */
export const clampHeight = (reported: number): number =>
  Math.min(HEIGHT.cap, Math.max(HEIGHT.least, Math.ceil(reported)));

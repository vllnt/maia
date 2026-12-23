import { Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  clampHeight,
  frameMessageOf,
  HEIGHT,
  isWindowReady,
  MESSAGE,
  windowHtmlOf,
} from "./protocol";

const APP = "https://app.example";
/** What a browser gives for a window that is not there. */
const NULL: unknown = JSON.parse("null");
const frame = { name: "frame" };
const stranger = { name: "stranger" };

const posted = (data: unknown, source: unknown = frame, origin = "null") => ({
  data,
  origin,
  source,
});

describe("frameMessageOf", () => {
  it("reads the three messages a frame may send", () => {
    expect(frameMessageOf(posted({ type: MESSAGE.ready }), frame)).toEqual(
      Option.some({ type: MESSAGE.ready }),
    );
    expect(frameMessageOf(posted({ type: MESSAGE.left }), frame)).toEqual(
      Option.some({ type: MESSAGE.left }),
    );
    expect(
      frameMessageOf(posted({ height: 240.5, type: MESSAGE.height }), frame),
    ).toEqual(Option.some({ height: 240.5, type: MESSAGE.height }));
  });

  it("drops a message from any window but the frame's", () => {
    expect(
      Option.isNone(
        frameMessageOf(posted({ type: MESSAGE.ready }, stranger), frame),
      ),
    ).toBe(true);
  });

  it("drops everything while the frame has no window, even an event with no source", () => {
    const heard = [NULL, undefined].map((none) =>
      frameMessageOf(
        { data: { type: MESSAGE.ready }, origin: "null", source: none },
        none,
      ),
    );
    expect(heard.every(Option.isNone)).toBe(true);
  });

  it("drops every other shape", () => {
    const shapes: readonly unknown[] = [
      undefined,
      NULL,
      "ready",
      MESSAGE.ready,
      {},
      { type: "ready" },
      { type: MESSAGE.render },
      { html: "<p>x</p>", type: MESSAGE.ready },
      { to: "https://elsewhere.example/", type: MESSAGE.left },
      { type: MESSAGE.height },
      { height: "240", type: MESSAGE.height },
      { height: Number.NaN, type: MESSAGE.height },
      { height: Number.POSITIVE_INFINITY, type: MESSAGE.height },
      { extra: 1, height: 240, type: MESSAGE.height },
      [MESSAGE.ready],
    ];
    const taken = shapes.filter((shape) =>
      Option.isSome(frameMessageOf(posted(shape), frame)),
    );
    expect(taken).toEqual([]);
  });
});

describe("the hand-off to a preview tab", () => {
  const opened = { name: "tab" };
  const ready = { type: MESSAGE.windowReady };
  const html = { html: "<p>page</p>", type: MESSAGE.windowHtml };

  it("answers the tab this page opened, on the app's origin", () => {
    expect(isWindowReady(posted(ready, opened, APP), opened, APP)).toBe(true);
  });

  it("answers no other window, origin or shape", () => {
    expect(isWindowReady(posted(ready, stranger, APP), opened, APP)).toBe(
      false,
    );
    expect(isWindowReady(posted(ready, opened, "null"), opened, APP)).toBe(
      false,
    );
    expect(
      isWindowReady(posted(ready, opened, "https://evil.example"), opened, APP),
    ).toBe(false);
    expect(
      isWindowReady(posted({ type: MESSAGE.ready }, opened, APP), opened, APP),
    ).toBe(false);
  });

  it("takes the HTML from the opener on the app's origin", () => {
    expect(windowHtmlOf(posted(html, opened, APP), opened, APP)).toEqual(
      Option.some("<p>page</p>"),
    );
  });

  it("takes it from no other window or origin, and not without an opener", () => {
    const refused = [
      windowHtmlOf(posted(html, stranger, APP), opened, APP),
      windowHtmlOf(posted(html, opened, "https://evil.example"), opened, APP),
      windowHtmlOf(posted(html, opened, "null"), opened, APP),
      windowHtmlOf({ data: html, origin: APP, source: NULL }, NULL, APP),
      windowHtmlOf(
        posted({ html: 1, type: MESSAGE.windowHtml }, opened, APP),
        opened,
        APP,
      ),
      windowHtmlOf(
        posted({ ...html, to: "elsewhere" }, opened, APP),
        opened,
        APP,
      ),
    ];
    expect(refused.every(Option.isNone)).toBe(true);
  });
});

describe("clampHeight", () => {
  it("keeps a height inside the least and the cap, in whole pixels", () => {
    expect(clampHeight(240.2)).toBe(241);
    expect(clampHeight(0)).toBe(HEIGHT.least);
    expect(clampHeight(-50)).toBe(HEIGHT.least);
    expect(clampHeight(1_000_000)).toBe(HEIGHT.cap);
  });
});

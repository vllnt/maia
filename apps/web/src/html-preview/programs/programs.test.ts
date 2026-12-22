import { Effect, Fiber, Layer, Option, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import type { FrameEvent } from "../protocol";
import { PreviewPage, type Target } from "../protocol";
import { MESSAGE, type Posted } from "../protocol";

import {
  followFrame,
  HANDOFF_DEADLINE,
  openInWindow,
  READY_DEADLINE,
  requestHtml,
} from "./programs";

const APP = "https://app.example";

type Post = { readonly message: unknown; readonly targetOrigin: string };

/** A window that records each message it gets. */
const windowOf = () => {
  const posts: Post[] = [];
  const target: Target = {
    postMessage: (message, targetOrigin) => {
      posts.push({ message, targetOrigin });
    },
  };
  return { posts, target };
};

/** A page that hears `events`, in order, and has these windows around it. */
const pageOf = ({
  events = Stream.never,
  opened,
  opener,
}: {
  readonly events?: Stream.Stream<Posted>;
  readonly opened?: Target;
  readonly opener?: Target;
}) =>
  Layer.succeed(PreviewPage, {
    events,
    open: Effect.succeed(Option.fromNullishOr(opened)),
    opener: Effect.succeed(Option.fromNullishOr(opener)),
    origin: Effect.succeed(APP),
  });

const heard = (...events: readonly Posted[]) => Stream.fromIterable(events);

const run = <TValue>(
  program: Effect.Effect<TValue, never, PreviewPage>,
  page: Layer.Layer<PreviewPage>,
) =>
  Effect.runPromise(
    program.pipe(Effect.provide(Layer.merge(TestClock.layer(), page))),
  );

/** Runs a program that waits, moves the clock past `deadline`, and joins it. */
const pastDeadline = <TValue>(
  program: Effect.Effect<TValue, never, PreviewPage>,
  deadline: Parameters<typeof TestClock.adjust>[0],
  page: Layer.Layer<PreviewPage>,
) =>
  run(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(program, {
        startImmediately: true,
      });
      yield* TestClock.adjust(deadline);
      return yield* Fiber.join(fiber);
    }),
    page,
  );

describe("followFrame", () => {
  const ready = { type: MESSAGE.ready };
  const hello = { message: { type: MESSAGE.hello }, targetOrigin: "*" };

  it("asks the frame to speak, then sends the HTML once it is ready, to any origin, and nothing else", async () => {
    const frame = windowOf();
    const events: FrameEvent[] = [];
    await run(
      followFrame(
        { contentWindow: frame.target },
        { html: "<p>page</p>" },
        (event) => events.push(event),
      ),
      pageOf({
        events: heard({ data: ready, origin: "null", source: frame.target }),
      }),
    );
    expect(frame.posts).toEqual([
      hello,
      {
        message: { html: "<p>page</p>", type: MESSAGE.render },
        targetOrigin: "*",
      },
    ]);
    expect(events).toEqual([{ kind: "ready" }]);
  });

  it("tells the frame a page runs no script when the preview says so", async () => {
    const frame = windowOf();
    const events: FrameEvent[] = [];
    await run(
      followFrame(
        { contentWindow: frame.target },
        { html: "<p>file</p>", scripts: false },
        (event) => events.push(event),
      ),
      pageOf({
        events: heard({ data: ready, origin: "null", source: frame.target }),
      }),
    );
    expect(frame.posts.at(-1)).toEqual({
      message: { html: "<p>file</p>", scripts: false, type: MESSAGE.render },
      targetOrigin: "*",
    });
    expect(events).toEqual([{ kind: "ready" }]);
  });

  it("sends it once, however often the page inside says it is ready", async () => {
    const frame = windowOf();
    const events: FrameEvent[] = [];
    const again = { data: ready, origin: "null", source: frame.target };
    await run(
      followFrame(
        { contentWindow: frame.target },
        { html: "<p>page</p>" },
        (event) => events.push(event),
      ),
      pageOf({ events: heard(again, again, again) }),
    );
    expect(frame.posts).toHaveLength(2);
    expect(events).toEqual([{ kind: "ready" }]);
  });

  it("follows the heights the frame reports", async () => {
    const frame = windowOf();
    const events: FrameEvent[] = [];
    const height = (value: number) => ({
      data: { height: value, type: MESSAGE.height },
      origin: "null",
      source: frame.target,
    });
    await run(
      followFrame(
        { contentWindow: frame.target },
        { html: "<p>page</p>" },
        (event) => events.push(event),
      ),
      pageOf({
        events: heard(
          { data: ready, origin: "null", source: frame.target },
          height(120),
          height(900),
        ),
      }),
    );
    expect(events).toEqual([
      { kind: "ready" },
      { height: 120, kind: "height" },
      { height: 900, kind: "height" },
    ]);
  });

  it("reports a frame whose page tried to leave", async () => {
    const frame = windowOf();
    const events: FrameEvent[] = [];
    await run(
      followFrame(
        { contentWindow: frame.target },
        { html: "<p>page</p>" },
        (event) => events.push(event),
      ),
      pageOf({
        events: heard(
          { data: ready, origin: "null", source: frame.target },
          {
            data: { type: MESSAGE.left },
            origin: "null",
            source: frame.target,
          },
        ),
      }),
    );
    expect(events).toEqual([{ kind: "ready" }, { kind: "left" }]);
  });

  it("hears no other window and no other shape", async () => {
    const frame = windowOf();
    const stranger = windowOf();
    const events: FrameEvent[] = [];
    await run(
      followFrame(
        { contentWindow: frame.target },
        { html: "<p>page</p>" },
        (event) => events.push(event),
      ),
      pageOf({
        events: heard(
          { data: ready, origin: APP, source: stranger.target },
          { data: ready, origin: "null", source: undefined },
          {
            data: { type: MESSAGE.left },
            origin: "null",
            source: stranger.target,
          },
          {
            data: { html: "<p>other</p>", type: MESSAGE.render },
            origin: "null",
            source: frame.target,
          },
          { data: "ready", origin: "null", source: frame.target },
        ),
      }),
    );
    expect(frame.posts).toEqual([hello]);
    expect(stranger.posts).toEqual([]);
    expect(events).toEqual([]);
  });

  it("reports a frame that stays silent past the deadline", async () => {
    const events: FrameEvent[] = [];
    const frame = windowOf();
    await run(
      Effect.gen(function* () {
        yield* Effect.forkChild(
          followFrame(
            { contentWindow: frame.target },
            { html: "<p>page</p>" },
            (event) => events.push(event),
          ),
          { startImmediately: true },
        );
        const before = [...events];
        yield* TestClock.adjust(READY_DEADLINE);
        expect(before).toEqual([]);
      }),
      pageOf({}),
    );
    expect(events).toEqual([{ kind: "expired" }]);
  });
});

describe("openInWindow", () => {
  const ready = { type: MESSAGE.windowReady };

  it("hands the HTML to the tab it opened, on the app's origin, each time it asks", async () => {
    const tab = windowOf();
    const refused: true[] = [];
    const asks = { data: ready, origin: APP, source: tab.target };
    await run(
      openInWindow("<p>page</p>", () => refused.push(true)),
      pageOf({ events: heard(asks, asks), opened: tab.target }),
    );
    const handed = {
      message: { html: "<p>page</p>", type: MESSAGE.windowHtml },
      targetOrigin: APP,
    };
    expect(tab.posts).toEqual([handed, handed]);
    expect(refused).toEqual([]);
  });

  it("hands it to no other window and to no other origin", async () => {
    const tab = windowOf();
    const stranger = windowOf();
    const refused: true[] = [];
    await run(
      openInWindow("<p>page</p>", () => refused.push(true)),
      pageOf({
        events: heard(
          { data: ready, origin: APP, source: stranger.target },
          { data: ready, origin: "https://evil.example", source: tab.target },
          { data: ready, origin: "null", source: tab.target },
        ),
        opened: tab.target,
      }),
    );
    expect(tab.posts).toEqual([]);
    expect(stranger.posts).toEqual([]);
  });

  it("says so when the host opens no tab", async () => {
    const refused: true[] = [];
    await run(
      openInWindow("<p>page</p>", () => refused.push(true)),
      pageOf({}),
    );
    expect(refused).toEqual([true]);
  });
});

describe("requestHtml", () => {
  const html = { html: "<p>page</p>", type: MESSAGE.windowHtml };

  it("asks its opener on the app's origin and takes its answer", async () => {
    const opener = windowOf();
    const answer = await run(
      requestHtml,
      pageOf({
        events: heard({ data: html, origin: APP, source: opener.target }),
        opener: opener.target,
      }),
    );
    expect(answer).toEqual(Option.some("<p>page</p>"));
    expect(opener.posts).toEqual([
      { message: { type: MESSAGE.windowReady }, targetOrigin: APP },
    ]);
  });

  it("takes no answer from another window or origin", async () => {
    const opener = windowOf();
    const stranger = windowOf();
    const answer = await run(
      requestHtml,
      pageOf({
        events: heard(
          { data: html, origin: APP, source: stranger.target },
          { data: html, origin: "https://evil.example", source: opener.target },
        ),
        opener: opener.target,
      }),
    );
    expect(Option.isNone(answer)).toBe(true);
  });

  it("has nothing to show without an opener, and asks no one", async () => {
    expect(Option.isNone(await run(requestHtml, pageOf({})))).toBe(true);
  });

  it("gives up when the opener stays silent past the deadline", async () => {
    const opener = windowOf();
    const answer = await pastDeadline(
      requestHtml,
      HANDOFF_DEADLINE,
      pageOf({ opener: opener.target }),
    );
    expect(Option.isNone(answer)).toBe(true);
    expect(opener.posts).toHaveLength(1);
  });
});

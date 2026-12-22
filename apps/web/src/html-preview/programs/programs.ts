import { Duration, Effect, Fiber, Option, Ref, Stream } from "effect";

import type { FrameEvent } from "../protocol";
import { type FrameElement, PreviewPage } from "../protocol";
import {
  type FrameMessage,
  frameMessageOf,
  isWindowReady,
  MESSAGE,
  windowHtmlOf,
} from "../protocol";

/** How long a frame may stay silent before the preview calls it unavailable. */
export const READY_DEADLINE = Duration.seconds(5);

/** How long a preview tab waits for its opener before it says there is nothing to show. */
export const HANDOFF_DEADLINE = Duration.seconds(5);

type Report = (event: FrameEvent) => void;

const some = <TValue>(option: Option.Option<TValue>) =>
  Stream.fromIterable(Option.toArray(option));

/** Tells a frame something. Its origin is opaque, so the message names no origin. */
const tell = (frame: FrameElement, message: object) =>
  Effect.sync(() => {
    frame.contentWindow?.postMessage(message, "*");
  });

const report = (on: Report, event: FrameEvent) =>
  Effect.sync(() => {
    on(event);
  });

/**
 * Answers one message of the frame: a height, or word that its page tried
 * to leave, goes to the preview, and the first announcement gets the HTML,
 * once, whatever the frame repeats.
 */
const answer =
  (
    frame: FrameElement,
    render: { readonly html: string; readonly scripts?: false },
    { on, sent }: { readonly on: Report; readonly sent: Ref.Ref<boolean> },
  ) =>
  (message: FrameMessage) => {
    switch (message.type) {
      case MESSAGE.height:
        return report(on, { height: message.height, kind: "height" });
      case MESSAGE.left:
        return report(on, { kind: "left" });
      case MESSAGE.ready:
        return Ref.getAndSet(sent, true).pipe(
          Effect.flatMap((already) =>
            already
              ? Effect.void
              : tell(frame, { ...render, type: MESSAGE.render }).pipe(
                  Effect.andThen(report(on, { kind: "ready" })),
                ),
          ),
        );
    }
  };

/**
 * Runs one frame until stopped. It first asks a frame that loaded before
 * this started to announce itself again. When the frame's script announces
 * itself, the HTML goes to it, once, and the message carries the HTML and,
 * for a page that runs no script, `scripts: false`, and nothing else. Every
 * later message of the frame is a height, or word that its page tried to
 * leave. A frame that says nothing by the deadline counts once as expired.
 */
export const followFrame = (
  frame: FrameElement,
  render: { readonly html: string; readonly scripts?: false },
  on: Report,
) =>
  Effect.gen(function* () {
    const page = yield* PreviewPage;
    const sent = yield* Ref.make(false);
    yield* Effect.forkChild(
      Effect.sleep(READY_DEADLINE).pipe(
        Effect.andThen(
          Effect.sync(() => {
            on({ kind: "expired" });
          }),
        ),
      ),
    );
    yield* tell(frame, { type: MESSAGE.hello });
    yield* page.events.pipe(
      Stream.flatMap((event) =>
        some(frameMessageOf(event, frame.contentWindow)),
      ),
      Stream.runForEach(answer(frame, render, { on, sent })),
    );
  });

/**
 * Opens the preview in a new tab and hands it the HTML each time it asks
 * (it asks again after a reload), until stopped. The tab is the app's own
 * preview page, so the message names the app's origin and reaches no other.
 * A host that opens no tab gets one call of `onRefused`, and nothing else
 * happens.
 */
export const openInWindow = (html: string, onRefused: () => void) =>
  Effect.gen(function* () {
    const page = yield* PreviewPage;
    const opened = yield* page.open;
    if (Option.isNone(opened)) {
      yield* Effect.sync(onRefused);
      return;
    }
    const origin = yield* page.origin;
    yield* page.events.pipe(
      Stream.filter((event) => isWindowReady(event, opened.value, origin)),
      Stream.runForEach(() =>
        Effect.sync(() => {
          opened.value.postMessage({ html, type: MESSAGE.windowHtml }, origin);
        }),
      ),
    );
  });

/**
 * The HTML a preview tab shows: it asks the page that opened it and takes
 * the first answer from that page on the app's own origin. Nothing when no
 * page opened it or none answers by the deadline.
 */
export const requestHtml = Effect.gen(function* () {
  const page = yield* PreviewPage;
  const opener = yield* page.opener;
  if (Option.isNone(opener)) return Option.none<string>();
  const origin = yield* page.origin;
  const html = yield* Effect.forkChild(
    page.events.pipe(
      Stream.flatMap((event) =>
        some(windowHtmlOf(event, opener.value, origin)),
      ),
      Stream.runHead,
    ),
    { startImmediately: true },
  );
  yield* Effect.sync(() => {
    opener.value.postMessage({ type: MESSAGE.windowReady }, origin);
  });
  return yield* Fiber.join(html).pipe(
    Effect.timeoutOption(HANDOFF_DEADLINE),
    Effect.map(Option.flatten),
  );
});

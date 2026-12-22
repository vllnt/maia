import { Effect, Fiber } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { whenShown } from "./visible";

/** A stand-in document: an event target with a visibility state the test sets. */
const page = Object.assign(new EventTarget(), {
  visibilityState: "visible",
});

const show = (shown: boolean) => {
  page.visibilityState = shown ? "visible" : "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  page.visibilityState = "visible";
  vi.stubGlobal("document", page);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("whenShown", () => {
  it("goes on at once while the page is on screen", async () => {
    await expect(Effect.runPromise(whenShown)).resolves.toBeUndefined();
  });

  it("waits while the page is hidden, and goes on when it is shown again", async () => {
    page.visibilityState = "hidden";
    let done = false;
    const fiber = Effect.runFork(
      Effect.tap(whenShown, () =>
        Effect.sync(() => {
          done = true;
        }),
      ),
    );
    await Effect.runPromise(Effect.yieldNow);
    show(false);
    await Effect.runPromise(Effect.yieldNow);
    expect(done).toBe(false);
    show(true);
    await Effect.runPromise(Fiber.join(fiber));
    expect(done).toBe(true);
  });
});

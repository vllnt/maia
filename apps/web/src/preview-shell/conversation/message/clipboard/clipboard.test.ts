import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  Clipboard,
  COPY_SHOWN,
  CopyFailed,
  type CopyState,
  copyText,
  copyWithFeedback,
} from "./clipboard";

/** A clipboard that records what it got, or refuses every write. */
const clipboardOf = (written: string[], refuse = false) =>
  Layer.succeed(Clipboard, {
    write: (text: string) =>
      refuse
        ? Effect.fail(new CopyFailed({ cause: "denied" }))
        : Effect.sync(() => {
            written.push(text);
          }),
  });

/** Runs a copy with feedback and reports what the control showed at each step. */
const play = (refuse: boolean) => {
  const written: string[] = [];
  const shown: (CopyState | undefined)[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        copyWithFeedback("copy", copyText("hello"), (state) => {
          shown.push(state);
        }),
        { startImmediately: true },
      );
      const during = [...shown];
      yield* TestClock.adjust(COPY_SHOWN);
      yield* Fiber.join(fiber);
      return { during, shown, written };
    }).pipe(
      Effect.provide(
        Layer.merge(TestClock.layer(), clipboardOf(written, refuse)),
      ),
    ),
  );
};

describe("copyWithFeedback", () => {
  it("shows Copied at once, writes the text, then clears", async () => {
    const { during, shown, written } = await play(false);
    expect(during).toEqual([{ key: "copy", ok: true }]);
    expect(written).toEqual(["hello"]);
    expect(shown.at(-1)).toBeUndefined();
  });

  it("rolls back to Copy failed when the clipboard refuses, then clears", async () => {
    const { during, shown, written } = await play(true);
    expect(written).toEqual([]);
    expect(during).toEqual([
      { key: "copy", ok: true },
      { key: "copy", ok: false },
    ]);
    expect(shown.at(-1)).toBeUndefined();
  });
});

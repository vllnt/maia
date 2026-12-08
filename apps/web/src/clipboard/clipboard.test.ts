import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { Clipboard, copyText } from "./clipboard";

describe("copyText", () => {
  it("writes the entire string through its clipboard service", () =>
    Effect.runPromise(
      copyText("/checkout/worktree with spaces").pipe(
        Effect.provideService(Clipboard, {
          write: (text) =>
            Effect.sync(() => {
              expect(text).toBe("/checkout/worktree with spaces");
            }),
        }),
      ),
    ));
});

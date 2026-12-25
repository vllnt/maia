import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Clipboard, CopyFailed } from "../../../../clipboard";

import { checkoutCommandOf, copyCommandEffect } from "./header";

describe("checkout command copy Effect", () => {
  it("copies gh pr checkout N through Effect Clipboard and reports failure politely", async () => {
    const copied: string[] = [];
    const okLayer = Layer.succeed(Clipboard, {
      write: (text) =>
        Effect.sync(() => {
          copied.push(text);
        }),
    });
    const command = checkoutCommandOf(12);
    expect(command).toBe("gh pr checkout 12");
    const ok = await Effect.runPromise(
      copyCommandEffect(command, command).pipe(Effect.provide(okLayer)),
    );
    expect(ok).toBe("Copied gh pr checkout 12.");
    expect(copied).toEqual(["gh pr checkout 12"]);

    const failLayer = Layer.succeed(Clipboard, {
      write: () => Effect.fail(new CopyFailed({ cause: "denied" })),
    });
    const failed = await Effect.runPromise(
      copyCommandEffect(command, command).pipe(Effect.provide(failLayer)),
    );
    expect(failed).toBe("Could not copy gh pr checkout 12.");
  });
});

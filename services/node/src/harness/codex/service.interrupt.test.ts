import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { ProcessResourceManager } from "../../runtime/process/resource/service.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/testing.js";

import { CodexRuntime } from "./service.js";

const testRuntimeLayer = CodexRuntime.layer.pipe(
  Layer.provide(
    Layer.succeed(
      ProcessResourceManager,
      ProcessResourceManager.of(makeTestProcessResourceManager().manager),
    ),
  ),
);

describe("CodexRuntime.interruptRunningTurn", () => {
  it("exposes the named Effect service entry and fails closed without a live turn", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        CodexRuntime.use((runtime) =>
          Effect.result(
            runtime.interruptRunningTurn({
              runtimeTurnId: "0198-turn",
              sessionId: "session_absent",
            }),
          ),
        ).pipe(Effect.provide(testRuntimeLayer)),
      ),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") {
      throw new Error("expected missing live turn to fail closed");
    }
    expect(result.failure).toMatchObject({
      code: "resource_not_found",
      message: "The live Codex turn is not available.",
    });
    expect(JSON.stringify(result)).not.toContain("0198-turn");
    expect(JSON.stringify(result)).not.toContain("session_absent");
  });
});

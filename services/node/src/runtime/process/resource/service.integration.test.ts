import { Buffer } from "node:buffer";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  fileExists,
  fixture,
  sha256Hex,
  shellSingleQuote,
  supportsDarwinHost,
  terminalManagerLayer,
  terminalManagerRequest,
  waitForActiveCount,
} from "../../../testing/darwin-native-host.js";
import { waitFor } from "../../../testing/fixture-wait.js";

import { ProcessResourceManager } from "./service.js";

const describeDarwin = supportsDarwinHost ? describe : describe.skip;

describeDarwin("PROOF ONLY: darwin hangup after exec", () => {
  it("PROOF ONLY: delivers HUP after exec with a widened window", async () => {
    const terminalId = "terminal_native_hangup_proof";
    // A started zsh catches SIGHUP and exits with status 1, so the hangup
    // waits until zsh has replaced itself with a target that keeps the
    // default disposition: the target writes its pid once it runs.
    const gate = join(fixture.root, "terminal-native-hangup-proof");
    const command = Buffer.from(
      `exec ${shellSingleQuote(fixture.target.executablePath)} gated ${shellSingleQuote(gate)} 1\n`,
    );
    const result = await Effect.runPromise(
      Effect.scoped(
        ProcessResourceManager.use((manager) =>
          Effect.gen(function* () {
            const process_ = yield* manager.spawn(
              terminalManagerRequest(terminalId),
            );
            if (process_.control !== "interactive-terminal") {
              return yield* Effect.die(
                "The interactive Terminal control was not exposed.",
              );
            }
            yield* process_.terminalControl.write({
              bytes: command,
              generation: 1,
              inputId: "input_terminal_hangup",
              inputSequence: 1,
              nativeOperationSequence: 2,
              sha256: sha256Hex(command),
              terminalId,
            });
            yield* waitFor(() => fileExists(`${gate}.pid`));
            yield* Effect.sleep("1500 millis");
            const signal = yield* process_.terminalControl.signal({
              generation: 1,
              nativeOperationSequence: 3,
              signal: "hangup",
              terminalId,
            });
            const exit = yield* process_.exit;
            yield* waitForActiveCount(manager, 0);
            return {
              active: yield* manager.activeCount,
              exit,
              signal,
            };
          }),
        ),
      ).pipe(
        Effect.provide(terminalManagerLayer()),
        Effect.timeout("10 seconds"),
      ),
    );
    expect(result.signal).toEqual({
      generation: 1,
      nativeOperationSequence: 3,
      operation: "signal",
      signal: "hangup",
      terminalId,
    });
    expect(result.exit).toMatchObject({ signal: "sighup", state: "exited" });
    expect(result.active).toBe(0);
  }, 15_000);
});

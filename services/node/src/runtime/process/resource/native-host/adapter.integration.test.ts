import { Buffer } from "node:buffer";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import {
  adapterLayer,
  collectText,
  fixture,
  noSignal,
  pidExists,
  request,
  supportsDarwinHost,
  terminalTargetLayer,
  terminalTargetRequest,
} from "../../../../testing/darwin-native-host.js";
import { readPids } from "../../../../testing/fixture-wait.js";

import { NativeProcessHostAdapter } from "./index.js";

const describeDarwin = supportsDarwinHost ? describe : describe.skip;

/** The most bytes one write to a managed process's input carries. */
const chunkBytes = 16 * 1024;

describeDarwin("darwin-arm64 host stdin hold", () => {
  it("holds input chunks sent faster than the target reads until its pending input drains", async () => {
    // 256 KiB, more than the target's pipe and the host's 64 KiB pending input hold, sent while the target reads nothing.
    const gate = join(fixture.root, "stdin-hold.gate");
    const input = Buffer.from("maia-native-burst-0123456789abc\n".repeat(8192));
    const result = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const process_ = yield* adapter.launch({
              registerPrepared: () =>
                Effect.succeed({ treeId: "darwin_native_input_burst" }),
              request: request(["gated-echo", gate]),
              targetTriple: "darwin-arm64",
            });
            const stdout = yield* collectText(process_.standardOutput).pipe(
              Effect.forkChild,
            );
            const standardInput = process_.standardInput;
            if (standardInput === undefined) {
              return yield* Effect.die("The stdin pipe was not created.");
            }
            const writes = yield* Effect.forEach(
              Array.from(
                { length: input.byteLength / chunkBytes },
                (_, index) =>
                  input.subarray(index * chunkBytes, (index + 1) * chunkBytes),
              ),
              (chunk) => standardInput.write(chunk),
              { discard: true },
            ).pipe(Effect.forkChild);
            // The target starts reading on its own clock, not after the writes, as a busy executor does.
            yield* Effect.sleep("300 millis");
            yield* Effect.promise(() => writeFile(gate, ""));
            yield* Fiber.join(writes);
            yield* standardInput.close;
            return {
              cleanup: yield* process_.cleanup,
              exit: yield* process_.exit,
              stdout: yield* Fiber.join(stdout),
            };
          }),
        ),
      ).pipe(Effect.provide(adapterLayer())),
    );
    expect(result).toEqual({
      cleanup: { proof: "cooperative_group_complete", state: "clean" },
      exit: { code: 0, signal: noSignal, state: "exited" },
      stdout: input.toString("utf8"),
    });
  });
});

describeDarwin("darwin-arm64 host terminal hangup", () => {
  it("resets the helper's ignored SIGHUP in the PTY child, so a hangup ends the target", async () => {
    // The helper ignores SIGHUP itself; with no shell between it and the
    // target, the helper's reset at spawn is what lets the hangup end it.
    const terminalId = "terminal_native_direct_hangup";
    const gate = join(fixture.root, "terminal-direct-hangup");
    const result = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const process_ = yield* adapter.launch({
              registerPrepared: () =>
                Effect.succeed({ treeId: "darwin_native_direct_hangup" }),
              request: terminalTargetRequest(terminalId, ["gated", gate, "1"]),
              targetTriple: "darwin-arm64",
            });
            const terminalControl = process_.terminalControl;
            if (terminalControl === undefined) {
              return yield* Effect.die(
                "The interactive Terminal control was not exposed.",
              );
            }
            const [targetPid] = yield* readPids(`${gate}.pid`);
            const signal = yield* terminalControl.signal({
              generation: 1,
              nativeOperationSequence: 2,
              signal: "hangup",
              terminalId,
            });
            return {
              exit: yield* process_.exit,
              signal,
              targetGone: !pidExists(targetPid ?? 0),
            };
          }),
        ),
      ).pipe(
        Effect.provide(terminalTargetLayer()),
        Effect.timeout("8 seconds"),
      ),
    );
    expect(result.signal).toMatchObject({ operation: "signal" });
    expect(result.exit).toMatchObject({ signal: "sighup", state: "exited" });
    expect(result.targetGone).toBe(true);
  }, 15_000);
});

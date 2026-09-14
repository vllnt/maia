import { type ChildProcess, spawn } from "node:child_process";

import { it as effectIt } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, vi } from "vitest";

import {
  type BootstrapConfirmationBinding,
  BootstrapConfirmationReader,
  makeNodeBootstrapConfirmationStream,
} from "./bootstrap-confirmation-reader.js";

vi.setConfig({ testTimeout: 3000 });

const binding: BootstrapConfirmationBinding = {
  commandId: "command_bootstrap_01",
  inputDigest: `sha256:${"a".repeat(64)}`,
  nodeEpoch: "epoch_01",
  previewId: "preview_01",
};
const serialized = JSON.stringify({
  ...binding,
  kind: "team-workspace.bootstrap.confirmation",
  schemaVersion: 1,
});
const childProgram = `
process.stdout.on("error", () => {});
const [payload, delay, keepOpen] = process.argv.slice(1);
setTimeout(() => {
  process.stdout.write(payload);
  if (keepOpen === "yes") setTimeout(() => process.stdout.write("late"), 100);
  else process.stdout.end();
}, Number(delay));
setTimeout(() => process.exit(0), 500);
`;

const stop = (child: ChildProcess): void => {
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
};

const launch = (payload: string, delay = 0, keepOpen = false) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      spawn(
        process.execPath,
        ["-e", childProgram, payload, String(delay), keepOpen ? "yes" : "no"],
        {
          stdio: ["ignore", "pipe", "ignore"],
        },
      ),
    ),
    (child) =>
      Effect.sync(() => {
        stop(child);
      }),
  );

const read = (child: ChildProcess) => {
  const stdout = child.stdout;
  if (stdout === null) return Effect.die("child stdout missing");
  return Effect.gen(function* () {
    const reader = yield* BootstrapConfirmationReader;
    return yield* reader.read(binding);
  }).pipe(
    Effect.provide(
      BootstrapConfirmationReader.layer(
        makeNodeBootstrapConfirmationStream(stdout),
      ),
    ),
  );
};

describe("bootstrap confirmation native readable boundary", () => {
  effectIt.effect("reads a real owned child pipe through EOF", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* launch(serialized);
        expect(yield* read(child)).toMatchObject(binding);
        expect(child.stdout?.closed).toBe(true);
      }),
    ),
  );

  effectIt.effect("rejects malformed and oversized native data", () =>
    Effect.scoped(
      Effect.forEach(["{", "x".repeat(4097)], (payload) =>
        Effect.gen(function* () {
          const child = yield* launch(payload);
          expect(yield* read(child).pipe(Effect.flip)).toMatchObject({
            code: "bootstrap_channel_invalid",
          });
        }),
      ),
    ),
  );

  effectIt.effect(
    "closes the owned readable on interruption while its writer remains open",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const child = yield* launch(serialized, 0, true);
          const reading = yield* read(child).pipe(
            Effect.flip,
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Fiber.interrupt(reading);
          expect(child.stdout?.closed).toBe(true);
          expect(child.exitCode).toBeNull();
        }),
      ),
  );

  effectIt.effect(
    "enforces the native EOF deadline while its writer remains open",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const child = yield* launch(serialized, 1000, true);
          const reading = yield* read(child).pipe(
            Effect.flip,
            Effect.forkChild({ startImmediately: true }),
          );
          yield* TestClock.adjust("5 minutes");
          expect(yield* Fiber.join(reading)).toMatchObject({
            code: "bootstrap_preview_expired",
          });
          expect(child.stdout?.closed).toBe(true);
          expect(child.exitCode).toBeNull();
        }),
      ),
  );
});

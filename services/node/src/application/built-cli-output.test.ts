import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, FileSystem, Stream } from "effect";
import { expect } from "vitest";

import {
  assertDiagnosticSecretsAbsent,
  captureCliOutput,
  maxCaptureBytes,
  maxDiagnosticBytes,
  spoolDiagnostics,
} from "./built-cli-output.test-support.js";

it.effect("CLI capture keeps the exact byte ceiling and rejects overflow", () =>
  Effect.gen(function* () {
    const exact = yield* captureCliOutput(
      Stream.make(Buffer.alloc(maxCaptureBytes, 97)),
      "CLI stdout",
    );
    expect(Buffer.byteLength(exact)).toBe(maxCaptureBytes);
    const overflow = yield* captureCliOutput(
      Stream.make(Buffer.alloc(maxCaptureBytes, 97), Buffer.from("b")),
      "CLI stderr",
    ).pipe(Effect.exit);
    expect(Exit.isFailure(overflow)).toBe(true);
  }),
);

it.effect(
  "diagnostics scan the whole lifetime, including early and cross-chunk secrets",
  () =>
    Effect.gen(function* () {
      const secret = "fixture-secret-only";
      yield* Effect.forEach(
        [
          [Buffer.from(secret), Buffer.alloc(maxCaptureBytes * 2, 97)],
          [Buffer.alloc(maxCaptureBytes * 2, 97), Buffer.from(secret)],
          [Buffer.from(secret.slice(0, 7)), Buffer.from(secret.slice(7))],
        ],
        (chunks) =>
          Effect.gen(function* () {
            const result = yield* assertDiagnosticSecretsAbsent(
              Stream.fromIterable(chunks),
              [secret],
            ).pipe(Effect.exit);
            expect(Exit.isFailure(result)).toBe(true);
          }),
      );
      yield* assertDiagnosticSecretsAbsent(
        Stream.make(Buffer.alloc(maxCaptureBytes * 2, 97)),
        [secret],
      );
    }),
);

it.effect(
  "diagnostic spool preserves all bytes with bounded tails and scoped cleanup",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      let directory = "";
      yield* Effect.gen(function* () {
        directory = yield* fs.makeTempDirectoryScoped({
          prefix: "maia-output-",
        });
        const path = `${directory}/diagnostics`;
        const chunks = [
          Buffer.from("early-secret"),
          Buffer.alloc(maxCaptureBytes, 97),
          Buffer.alloc(maxCaptureBytes, 98),
        ];
        let largestTail = 0;
        yield* spoolDiagnostics(Stream.fromIterable(chunks), path, (tail) =>
          Effect.sync(() => {
            largestTail = Math.max(largestTail, tail.length);
          }),
        );
        expect(largestTail).toBe(maxCaptureBytes);
        expect(Number((yield* fs.stat(path)).size)).toBe(
          maxCaptureBytes * 2 + 12,
        );
        // Learn the proof after capture; check bytes from before publication.
        const checked = yield* assertDiagnosticSecretsAbsent(fs.stream(path), [
          "early-secret",
        ]).pipe(Effect.exit);
        expect(Exit.isFailure(checked)).toBe(true);
      }).pipe(Effect.scoped);
      expect(yield* fs.exists(directory)).toBe(false);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("diagnostic lifetime budget accepts the exact boundary", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({
      prefix: "maia-output-",
    });
    const path = `${directory}/diagnostics`;
    const written = yield* spoolDiagnostics(
      Stream.make(Buffer.alloc(maxDiagnosticBytes - 1, 97), Buffer.from("b")),
      path,
    );
    expect(written).toBe(maxDiagnosticBytes);
    expect(Number((yield* fs.stat(path)).size)).toBe(maxDiagnosticBytes);
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "diagnostic overflow rejects the whole chunk before writing and cleans up",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.forEach(
        [0, maxDiagnosticBytes - 1, maxDiagnosticBytes],
        (prefixBytes) =>
          Effect.gen(function* () {
            let directory = "";
            let finalized = false;
            yield* Effect.gen(function* () {
              directory = yield* fs.makeTempDirectoryScoped({
                prefix: "maia-output-",
              });
              const path = `${directory}/diagnostics`;
              const result = yield* spoolDiagnostics(
                Stream.make(
                  Buffer.alloc(prefixBytes, 97),
                  Buffer.alloc(maxDiagnosticBytes - prefixBytes + 1, 98),
                ).pipe(
                  Stream.ensuring(
                    Effect.sync(() => {
                      finalized = true;
                    }),
                  ),
                ),
                path,
              ).pipe(Effect.exit);
              expect(Exit.isFailure(result)).toBe(true);
              expect(finalized).toBe(true);
              // Never accept a truncated capture as successful secret-scan evidence.
              expect(Number((yield* fs.stat(path)).size)).toBe(prefixBytes);
            }).pipe(Effect.scoped);
            expect(yield* fs.exists(directory)).toBe(false);
          }),
      );
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "diagnostic owner cancellation closes the spool before root removal",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const observed = yield* Deferred.make<true>();
      let directory = "";
      let finalized = false;
      yield* Effect.gen(function* () {
        directory = yield* fs.makeTempDirectoryScoped({
          prefix: "maia-output-",
        });
        yield* spoolDiagnostics(
          Stream.make(Buffer.from("diagnostic")).pipe(
            Stream.concat(Stream.fromEffect(Effect.never)),
            Stream.ensuring(
              Effect.sync(() => {
                finalized = true;
              }),
            ),
          ),
          `${directory}/diagnostics`,
          () => Deferred.succeed(observed, true),
        ).pipe(Effect.forkScoped);
        yield* Deferred.await(observed);
      }).pipe(Effect.scoped);
      expect(finalized).toBe(true);
      expect(yield* fs.exists(directory)).toBe(false);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "diagnostic file and scan errors cannot become successful captures",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({
        prefix: "maia-output-",
      });
      const written = yield* spoolDiagnostics(
        Stream.make(Buffer.from("bytes")),
        directory,
      ).pipe(Effect.exit);
      expect(Exit.isFailure(written)).toBe(true);
      const checked = yield* assertDiagnosticSecretsAbsent(
        Stream.fail(new Error("fixture read failure")),
        ["secret"],
      ).pipe(Effect.exit);
      expect(Exit.isFailure(checked)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "diagnostic stream and teardown failures remain failures after cleanup",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.forEach([false, true], (teardown) =>
        Effect.gen(function* () {
          let directory = "";
          let finalized = false;
          const failure = new Error("fixture diagnostic failure");
          const result = yield* Effect.gen(function* () {
            directory = yield* fs.makeTempDirectoryScoped({
              prefix: "maia-output-",
            });
            const stream = teardown
              ? Stream.make(Buffer.from("diagnostic")).pipe(
                  Stream.ensuring(Effect.die(failure)),
                )
              : Stream.fail(failure);
            const fiber = yield* spoolDiagnostics(
              stream,
              `${directory}/diagnostics`,
            ).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  finalized = true;
                }),
              ),
              Effect.forkScoped,
            );
            yield* Fiber.join(fiber);
          }).pipe(Effect.scoped, Effect.exit);
          expect(Exit.isFailure(result)).toBe(true);
          expect(finalized).toBe(true);
          expect(yield* fs.exists(directory)).toBe(false);
        }),
      );
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

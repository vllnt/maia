import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import type { Writable } from "node:stream";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { build } from "esbuild";
import { describe, expect } from "vitest";

const frame = JSON.stringify({
  commandId: "command_bootstrap_01",
  inputDigest: `sha256:${"a".repeat(64)}`,
  kind: "team-workspace.bootstrap.confirmation",
  nodeEpoch: "epoch_01",
  previewId: "preview_01",
  schemaVersion: 1,
});

type Mode = "cancel" | "file" | "missing" | "pipe";

// Minimal native boundary for Node's fourth stdio slot. Cleanup awaits close,
// including on the enclosing Effect's hard wall-clock timeout.
const runChild = (
  fixture: string,
  root: string,
  [mode, payload]: readonly [Mode, string],
) =>
  Effect.callback<
    {
      code: null | number;
      signal: null | string;
      stderr: string;
      stdout: string;
    },
    Error
  >((resume) => {
    const fd = mode === "file" ? openSync(`${root}/frame`, "r") : undefined;
    const child = spawn(process.execPath, [fixture], {
      cwd: root,
      env: Object.fromEntries([
        ["HOME", root],
        ["USERPROFILE", root],
      ]),
      stdio: [
        "ignore",
        "pipe",
        "pipe",
        mode === "missing" ? "ignore" : (fd ?? "pipe"),
      ],
    });
    if (fd !== undefined) closeSync(fd);
    let stdout = "";
    let stderr = "";
    let sent = false;
    const writer = child.stdio[3] as null | Writable;
    // Rejection can close the channel before a parent write completes.
    writer?.on("error", () => {
      /* The child outcome determines rejection. */
    });
    const capture = (chunk: Buffer, output: "stderr" | "stdout"): void => {
      if (
        Buffer.byteLength(stdout) + Buffer.byteLength(stderr) + chunk.length >
        1024
      ) {
        resume(Effect.fail(new Error("Fixture output exceeded its bound.")));
        return;
      }
      if (output === "stdout") stdout += chunk.toString("utf8");
      else stderr += chunk.toString("utf8");
      if (!sent && stdout.includes("ready\n")) {
        sent = true;
        if (mode === "cancel") child.kill("SIGTERM");
        else writer?.end(payload);
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      capture(chunk, "stdout");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      capture(chunk, "stderr");
    });
    child.once("error", () => {
      resume(Effect.fail(new Error("Fixture launch failed.")));
    });
    let closed = false;
    child.once("close", (code, signal) => {
      closed = true;
      resume(Effect.succeed({ code, signal, stderr, stdout }));
    });
    return Effect.callback((done) => {
      if (closed) {
        done(Effect.void);
        return;
      }
      child.once("close", () => {
        done(Effect.void);
      });
      child.kill("SIGKILL");
    });
  }).pipe(Effect.timeout("5 seconds"));

const supported = process.platform === "darwin" || process.platform === "linux";
(supported ? describe : describe.skip)(
  "bootstrap intentional child FD3 (POSIX only)",
  () => {
    effectIt.live(
      "uses the current reader, rejects invalid channels/frames, and closes on SIGTERM",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            expect(process.versions.node.split(".")[0]).toBe("24");
            const fs = yield* FileSystem.FileSystem;
            const root = yield* fs.makeTempDirectoryScoped({
              prefix: "maia-bootstrap-fd3-",
            });
            const fixture = `${root}/fixture.mjs`;
            // Bundle current source and official Effect, never a stale dist artifact.
            yield* Effect.tryPromise({
              catch: () => new Error("Fixture compilation failed."),
              try: () =>
                build({
                  bundle: true,
                  entryPoints: [
                    fileURLToPath(
                      new URL(
                        "testing/bootstrap-fd3-child.ts",
                        import.meta.url,
                      ),
                    ),
                  ],
                  format: "esm",
                  logLevel: "silent",
                  outfile: fixture,
                  platform: "node",
                  target: "node24",
                }),
            });
            yield* fs.writeFileString(`${root}/frame`, frame);
            yield* Effect.forEach(
              [
                ["pipe", frame, "accepted"],
                ["missing", "", "rejected"],
                ["file", "", "rejected"],
                [
                  "pipe",
                  JSON.stringify({
                    kind: "session.attachment",
                    schemaVersion: 1,
                  }),
                  "rejected",
                ],
                ["pipe", frame.slice(0, -1), "rejected"],
                ["pipe", `${frame}${frame}`, "rejected"],
                ["pipe", "x".repeat(4097), "rejected"],
                ["pipe", "", "rejected"],
              ] as const,
              ([mode, payload, outcome]) =>
                Effect.gen(function* () {
                  const result = yield* runChild(fixture, root, [
                    mode,
                    payload,
                  ]);
                  expect(result.code).toBe(0);
                  expect(result.signal).toBeNull();
                  expect(result.stderr).toBe("");
                  expect(result.stdout).toBe(
                    mode === "pipe"
                      ? `ready\nclosed\n${outcome}\n`
                      : `${outcome}\n`,
                  );
                }),
            );
            const cancelled = yield* runChild(fixture, root, ["cancel", ""]);
            expect(cancelled.stdout).toBe("ready\nclosed\n");
            expect(cancelled.stderr).toBe("");
            // Official runMain maps signal interruption to exit code 130.
            expect(cancelled.code).toBe(130);
            expect(cancelled.signal).toBeNull();
          }),
        ).pipe(Effect.provide(NodeFileSystem.layer)),
      { timeout: 20_000 },
    );
  },
);

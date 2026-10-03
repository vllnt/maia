import { accessSync, constants } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { expect } from "vitest";

import { CODEX_WORKER_PROMPT_ARGUMENTS } from "../../harness/codex/index.js";

import { makeVendorCliService } from "./vendor-cli.js";

/**
 * The installed Codex against Maia's worker prompt keys (D-105): two
 * `codex debug prompt-input` renders in temporary homes, no model call,
 * network or sign-in. Skipped where no `codex` is on PATH.
 */
const executable = (process.env.PATH ?? "")
  .split(delimiter)
  .filter((directory) => directory !== "")
  .map((directory) => join(directory, "codex"))
  .find((path) => {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });

const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

const temporaryHome = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-codex-prompt-home-"))),
  (home) => Effect.promise(() => rm(home, { force: true, recursive: true })),
);

it.live.skipIf(executable === undefined)(
  "the installed Codex drops the Skills list and multi-agent text for Maia's worker keys",
  () =>
    Effect.gen(function* () {
      const home = yield* temporaryHome;
      const cli = yield* makeVendorCliService({
        codexWorkerPromptArguments: CODEX_WORKER_PROMPT_ARGUMENTS,
        environment: { ["HOME"]: home, ["PATH"]: process.env.PATH },
        timeout: "20 seconds",
      }).pipe(Effect.provide(platform));
      const codex = yield* cli.detect("codex-cli");
      expect(codex.binary.found).toBe(true);
      expect(codex.workerPrompt).toBe("ok");
    }).pipe(Effect.scoped),
  30_000,
);

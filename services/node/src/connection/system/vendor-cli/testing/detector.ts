import { readFile } from "node:fs/promises";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { type Duration, Effect, Layer } from "effect";

import { CODEX_WORKER_PROMPT_ARGUMENTS } from "../../../../harness/codex/index.js";
import type { VendorFakes } from "../../../testing/vendor-fakes.js";
import { makeVendorCliService } from "../vendor-cli.js";

export const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

/** The Node's own environment, with every vendor variable a Session must not see. */
export const nodeEnvironment = (
  fakes: VendorFakes,
  path = `${fakes.bin}:/usr/bin:/bin`,
) => ({
  ["ANTHROPIC_API_KEY"]: "ambient-anthropic-key",
  ["ANTHROPIC_BASE_URL"]: "https://ambient.example",
  ["CLAUDE_CONFIG_DIR"]: "/ambient/claude",
  ["CODEX_HOME"]: "/ambient/codex",
  ["HOME"]: fakes.home,
  ["LANG"]: "en_US.UTF-8",
  ["OPENAI_API_KEY"]: "ambient-openai-key",
  ["PATH"]: path,
  ["USER"]: "person",
});

export const detector = (
  fakes: VendorFakes,
  options: { readonly path?: string; readonly timeout?: Duration.Input } = {},
) =>
  makeVendorCliService({
    codexWorkerPromptArguments: CODEX_WORKER_PROMPT_ARGUMENTS,
    environment: nodeEnvironment(fakes, options.path),
    maiaVersion: "0.1.0",
    systemDirectories: [fakes.system],
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
  }).pipe(Effect.provide(platform));

export const recorded = (fakes: VendorFakes, file: string) =>
  Effect.promise(() => readFile(join(fakes.records, file), "utf8"));

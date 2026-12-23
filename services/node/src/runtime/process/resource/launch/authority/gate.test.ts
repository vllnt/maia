import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { RegisteredProcessResourceLaunchRequest } from "../../contract/index.js";

import { spawnGatedProcess } from "./gate.js";

const fileExists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const request = (
  directory: string,
  productPath: string,
): RegisteredProcessResourceLaunchRequest => ({
  arguments_: [
    "--eval",
    "require('node:fs').writeFileSync(process.argv[1], 'started')",
    productPath,
  ],
  environment: {},
  executable: process.execPath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 2,
    maximumWallTimeMilliseconds: 60_000,
  },
  owner: { commandId: "command_gate", kind: "codex-probe" },
  selectedTier: "vouched_runtime",
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: directory,
});

describe("process launch gate", () => {
  it("fails before child creation while identity-bound signalling is unavailable", async () => {
    const directory = await mkdtemp(join(tmpdir(), "maia-process-gate-"));
    const productPath = join(directory, "product.txt");
    try {
      const result = await Effect.runPromise(
        Effect.result(spawnGatedProcess(request(directory, productPath))),
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          code: "transport_failed",
          message: "Identity-bound managed process spawning is unavailable.",
        },
      });
      expect(await fileExists(productPath)).toBe(false);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
});

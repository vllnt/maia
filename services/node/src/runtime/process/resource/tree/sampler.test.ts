import { readdir } from "node:fs/promises";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { processResourcePolicy } from "../contract/index.js";

import { sampleProcessGroups } from "./sampler.js";

const openFileDescriptorCount = async (): Promise<number> => {
  const entries = await readdir("/proc/self/fd");
  return entries.length;
};

describe("process resource sampler", () => {
  it("fails before spawning an unregistered sampler helper", async () => {
    const result = await Effect.runPromise(
      Effect.result(sampleProcessGroups([process.pid])),
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: "platform_unsupported",
    });
  });

  it.runIf(process.platform === "linux")(
    "opens no handles for an unavailable low-result sample",
    async () => {
      const before = await openFileDescriptorCount();
      const result = await Effect.runPromise(
        Effect.result(sampleProcessGroups([Number.MAX_SAFE_INTEGER])),
      );
      const after = await openFileDescriptorCount();
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: "platform_unsupported",
      });
      expect(after).toBeLessThanOrEqual(before);
    },
  );

  it("rejects an oversized shared process-group request before sampling", async () => {
    const groups = Array.from(
      { length: processResourcePolicy.maximumActiveTrees + 1 },
      () => process.pid,
    );
    const result = await Effect.runPromise(
      Effect.result(sampleProcessGroups(groups)),
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: "sampler_output_limit",
    });
  });
});

import { arch, cpus, loadavg, release } from "node:os";
import { join } from "node:path";
import process from "node:process";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";

const host = () => ({
  architecture: arch(),
  cpuCount: cpus().length,
  cpuModel: cpus()[0]?.model ?? "unknown",
  loadAverage: loadavg(),
  node: process.version,
  osRelease: release(),
  platform: process.platform,
});

/**
 * Writes one benchmark's evidence to `.artifacts/benchmarks/<name>`, with the
 * host it ran on, for `pnpm metrics --suite observation` to read.
 */
export const writeBenchmarkReport = (
  name: string,
  report: Record<string, unknown>,
) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const directory = join(
      import.meta.dirname,
      "../../../../../.artifacts/benchmarks",
    );
    yield* filesystem.makeDirectory(directory, { recursive: true });
    yield* filesystem.writeFileString(
      join(directory, name),
      `${JSON.stringify(
        {
          ...report,
          capturedAt: new Date().toISOString(),
          host: host(),
        },
        undefined,
        2,
      )}\n`,
    );
  }).pipe(Effect.provide(NodeFileSystem.layer));

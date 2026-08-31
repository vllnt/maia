import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const PROCESS_DEADLINE_MS = 8000;
const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;

export const initializeSessionGitRepository = async (
  parent: string,
  directoryName = "repository",
): Promise<string> => {
  const path = join(parent, directoryName);
  await mkdir(path, { mode: 0o700 });
  const run = (arguments_: readonly string[]): void => {
    const result = spawnSync("git", ["-C", path, ...arguments_], {
      encoding: "utf8",
      maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
      timeout: PROCESS_DEADLINE_MS,
    });
    if (
      result.error !== undefined ||
      result.signal !== null ||
      result.status !== 0
    ) {
      throw result.error ?? new Error(result.stderr);
    }
  };
  run(["init", "--quiet"]);
  run(["config", "user.email", "maia@example.invalid"]);
  run(["config", "user.name", "Maia Integration"]);
  await writeFile(join(path, "README.md"), "# Maia\n", "utf8");
  run(["add", "README.md"]);
  run(["commit", "--quiet", "--message", "initial"]);
  return path;
};

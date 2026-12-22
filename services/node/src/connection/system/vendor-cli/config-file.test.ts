import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Option } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readCliConfigFile } from "./config-file.js";

let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-cli-config-"));
});

afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const read = (path: string) =>
  Effect.runPromise(
    readCliConfigFile(path).pipe(
      Effect.map(Option.getOrElse(() => "none")),
      Effect.orElseSucceed(() => "failed"),
    ),
  );

describe("a CLI's config file", () => {
  it("reads a regular file of at most 1 MiB, through a link too", async () => {
    const file = join(directory, "settings.json");
    await writeFile(file, "x".repeat(1024 * 1024));
    expect(await read(file)).toHaveLength(1024 * 1024);
    await symlink(file, join(directory, "linked.json"));
    expect(await read(join(directory, "linked.json"))).toHaveLength(
      1024 * 1024,
    );
  });

  it("gives none for a larger file and a folder, and fails on a missing file", async () => {
    const large = join(directory, "large.json");
    await writeFile(large, "x".repeat(1024 * 1024 + 1));
    expect(await read(large)).toBe("none");
    await mkdir(join(directory, "folder"));
    expect(await read(join(directory, "folder"))).toBe("none");
    expect(await read(join(directory, "missing.json"))).toBe("failed");
  });

  it.skipIf(process.platform === "win32")(
    "gives none for a FIFO with no writer at once, instead of waiting for one",
    async () => {
      const fifo = join(directory, "settings.json");
      execFileSync("mkfifo", [fifo]);
      expect(await read(fifo)).toBe("none");
    },
  );
});

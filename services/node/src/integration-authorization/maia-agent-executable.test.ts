import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect } from "vitest";

import { resolveMaiaAgentExecutable } from "./maia-agent-executable.js";

let root = "";

const folder = (name: string) => join(root, name);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-agent-exe-"));
  await Promise.all(
    ["real", "linked", "empty", "plain", "none"].map((name) =>
      mkdir(folder(name)),
    ),
  );
  await writeFile(join(folder("real"), "maia"), "#!/bin/sh\n");
  await chmod(join(folder("real"), "maia"), 0o755);
  await symlink(join(folder("real"), "maia"), join(folder("linked"), "maia"));
  await writeFile(join(folder("empty"), "maia"), "");
  await chmod(join(folder("empty"), "maia"), 0o755);
  await writeFile(join(folder("plain"), "maia"), "#!/bin/sh\n");
  await chmod(join(folder("plain"), "maia"), 0o644);
});

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

const path = (...names: readonly string[]) =>
  names.map((name) => folder(name)).join(delimiter);

describe("the maia-agent executable", () => {
  it.effect("is the real path of the first maia on the PATH", () =>
    Effect.gen(function* () {
      const real = join(folder("real"), "maia");
      expect(yield* resolveMaiaAgentExecutable(path("none", "linked"))).toBe(
        real,
      );
      expect(yield* resolveMaiaAgentExecutable(path("real", "linked"))).toBe(
        real,
      );
    }),
  );

  it.effect(
    "is refused when the first maia is empty or not executable, never a later one",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.forEach(["empty", "plain"], (first) =>
          Effect.flip(resolveMaiaAgentExecutable(path(first, "real"))),
        );
        expect(refused.map(({ code }) => code)).toEqual([
          "resource_not_found",
          "resource_not_found",
        ]);
      }),
  );

  it.effect("is refused when no folder on the PATH holds maia", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        resolveMaiaAgentExecutable(path("none")),
      );
      expect(refused.message).toContain("No executable maia");
    }),
  );
});

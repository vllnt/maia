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

import {
  PI_RPC_COMMANDS,
  resolvePiRpcExecutable,
} from "./pi-rpc-executable.js";

let root = "";

const folder = (name: string) => join(root, name);

const COMMANDS = Object.values(PI_RPC_COMMANDS);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-rpc-exe-"));
  await Promise.all(
    ["real", "linked", "empty", "plain", "none"].map((name) =>
      mkdir(folder(name)),
    ),
  );
  await Promise.all(
    COMMANDS.map(async (command) => {
      await writeFile(join(folder("real"), command), "#!/bin/sh\n");
      await chmod(join(folder("real"), command), 0o755);
      await symlink(
        join(folder("real"), command),
        join(folder("linked"), command),
      );
      await writeFile(join(folder("empty"), command), "");
      await chmod(join(folder("empty"), command), 0o755);
      await writeFile(join(folder("plain"), command), "#!/bin/sh\n");
      await chmod(join(folder("plain"), command), 0o644);
    }),
  );
});

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

const path = (...names: readonly string[]) =>
  names.map((name) => folder(name)).join(delimiter);

describe.each(Object.entries(PI_RPC_COMMANDS))(
  "the %s executable",
  (integration, command) => {
    const resolve = (pathValue: string) =>
      resolvePiRpcExecutable(
        integration === "pi" ? "pi" : "maia-agent",
        pathValue,
      );

    it.effect(`is the real path of the first ${command} on the PATH`, () =>
      Effect.gen(function* () {
        const real = join(folder("real"), command);
        expect(yield* resolve(path("none", "linked"))).toBe(real);
        expect(yield* resolve(path("real", "linked"))).toBe(real);
      }),
    );

    it.effect(
      `is refused when the first ${command} is empty or not executable, never a later one`,
      () =>
        Effect.gen(function* () {
          const refused = yield* Effect.forEach(["empty", "plain"], (first) =>
            Effect.flip(resolve(path(first, "real"))),
          );
          expect(refused.map(({ code }) => code)).toEqual([
            "resource_not_found",
            "resource_not_found",
          ]);
        }),
    );

    it.effect(`is refused when no folder on the PATH holds ${command}`, () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(resolve(path("none")));
        expect(refused.message).toContain(`No executable ${command}`);
      }),
    );
  },
);

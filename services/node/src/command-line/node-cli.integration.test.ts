import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

const binary = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const invoke = (arguments_: readonly string[]) =>
  Effect.sync(() =>
    spawnSync(process.execPath, [binary, ...arguments_], {
      encoding: "utf8",
      env: { ...process.env, ["MAIA_NODE_COMPILE_CACHE"]: "0" },
      maxBuffer: 64 * 1024,
      timeout: 8000,
    }),
  );

describe("built Node CLI runtime-profile surface", () => {
  it("advertises the explicit profile selector without starting Desktop", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* invoke(["--json", "--help"]);
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(JSON.parse(result.stdout)).toMatchObject({
          ok: true,
          result: {
            command: "help",
            usage: expect.arrayContaining([
              expect.stringContaining("--profile"),
            ]),
          },
        });
      }),
    ));

  it.each([
    ["--desktop", "--profile"],
    ["--desktop", "--profile", "../outside"],
    ["--desktop", "--profile", "a", "--profile", "b"],
    ["--version", "--profile", "a"],
  ])("rejects invalid profile invocation before startup: %j", (...arguments_) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* invoke([...arguments_, "--json"]);
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status).toBe(64);
        expect(result.stdout).toBe("");
        expect(JSON.parse(result.stderr)).toMatchObject({
          error: { code: "invalid_argument" },
          ok: false,
        });
      }),
    ),
  );
});

import { readdir, readFile, stat } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import type * as EffectNamespace from "effect";
import { Effect } from "effect";

const browserEffect = <TValue>(run: () => Promise<TValue>) =>
  Effect.tryPromise(run);

// Resolve fixture access to generated modules without pinning Metro IDs.
const exportedModuleId = (
  lines: readonly string[],
  properties: readonly string[],
) => {
  const matches = lines.filter((line) =>
    properties.every((name) => line.includes(`"${name}",{enumerable:`)),
  );
  expect(matches).toHaveLength(1);
  const id = matches[0]?.match(/\},([0-9]+),\[[0-9,]*\]\);$/u)?.[1];
  if (id === undefined) throw new Error("Missing exported Effect module ID.");
  return Number(id);
};

const exportFixture = Effect.gen(function* () {
  const root = new URL("../dist/_expo/static/js/web/", import.meta.url);
  const files = yield* Effect.tryPromise(() => readdir(root));
  const entries = files.filter((name) => /^entry-[a-f0-9]+\.js$/u.test(name));
  expect(entries).toHaveLength(1);
  const name = entries[0];
  if (name === undefined)
    return yield* Effect.fail(new Error("Missing client export."));
  const path = new URL(name, root);
  const size = yield* Effect.tryPromise(() => stat(path));
  expect(size.size).toBeLessThan(8 * 1024 * 1024);
  const source = yield* Effect.tryPromise(() => readFile(path, "utf8"));
  const lines = source.split("\n");
  return {
    context: exportedModuleId(lines, ["ServiceTypeId", "Service", "empty"]),
    effect: exportedModuleId(lines, ["runPromise", "gen", "provide"]),
    layer: exportedModuleId(lines, ["isLayer", "succeed", "build"]),
  };
});

type ExportedEffect = Pick<
  typeof EffectNamespace,
  "Context" | "Effect" | "Layer"
>;

test("@desktop @desktop-webkit exported Effect layers preserve Context and finalizers", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fixture = yield* exportFixture;
      yield* browserEffect(() => page.goto("/"));
      const result = yield* browserEffect(() =>
        page.evaluate((ids) => {
          const require = Reflect.get(globalThis, "__r") as (
            id: number,
          ) => unknown;
          const context = require(ids.context) as ExportedEffect["Context"];
          const effect = require(ids.effect) as ExportedEffect["Effect"];
          const layer = require(ids.layer) as ExportedEffect["Layer"];
          const valueService = context.Service<{
            readonly value: string;
          }>("maia/test/exported-layer");
          let released = false;
          return effect.runPromise(
            effect.gen(function* () {
              const value = yield* effect
                .gen(function* () {
                  const service = yield* valueService;
                  yield* effect.addFinalizer(() =>
                    effect.sync(() => {
                      released = true;
                    }),
                  );
                  return service.value;
                })
                .pipe(
                  effect.provide(
                    layer.succeed(valueService, { value: "synthetic" }),
                  ),
                  effect.scoped,
                );
              return {
                emptyMapSize: context.empty().mapUnsafe.size,
                released,
                value,
              };
            }),
          );
        }, fixture),
      );
      expect(result).toEqual({
        emptyMapSize: 0,
        released: true,
        value: "synthetic",
      });
    }),
  ));

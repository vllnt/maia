import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";

import { Context, Effect } from "effect";
import type * as EffectContext from "effect/Context";

import loadConfig from "../babel.config.ts";

type ContextModule = typeof EffectContext;
type FixtureModule = { exports: ContextModule };
type EvaluateModule = (
  require: NodeJS.Require,
  module: FixtureModule,
  exports: ContextModule,
) => void;

const require = createRequire(import.meta.url);
const expoRequire = createRequire(require.resolve("expo/package.json"));
const contextPath = require.resolve("effect/Context");
const contextRequire = createRequire(contextPath);
const presetPath = expoRequire.resolve("babel-preset-expo");
const configPath = fileURLToPath(
  new URL("../babel.config.ts", import.meta.url),
);
const babel = require("@babel/core") as {
  readonly transformSync: (
    source: string,
    options: object,
  ) => null | { readonly code?: null | string };
};

const transformOptions = (configured: boolean) => ({
  babelrc: false,
  caller: {
    bundler: "metro",
    isDev: false,
    isServer: false,
    name: "metro",
    platform: "web",
    supportsStaticESM: false,
  },
  configFile: configured ? configPath : false,
  filename: contextPath,
  ...(configured
    ? {}
    : { presets: [[presetPath, { reanimated: false, worklets: false }]] }),
});

const transformedContext = (configured: boolean) =>
  Effect.gen(function* () {
    const source = yield* Effect.tryPromise(() =>
      readFile(contextPath, "utf8"),
    );
    return yield* Effect.try(() => {
      const result = babel.transformSync(source, transformOptions(configured));
      assert.equal(typeof result?.code, "string");
      const module: FixtureModule = { exports: {} as ContextModule };
      // Execute the installed Effect module with its installed dependencies.
      // This VM boundary is not a sandbox or a product runtime.
      const evaluate = compileFunction(result?.code ?? "", [
        "require",
        "module",
        "exports",
      ]) as EvaluateModule;
      evaluate(contextRequire, module, module.exports);
      return module.exports;
    });
  });

const assertReceiverBoundAccessor = (implementation: ContextModule) => {
  const key = Context.Service("maia/test/context-transform");
  const first = implementation.make(key, "first");
  const second = implementation.make(key, "second");
  const descriptor = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(first),
    "mapUnsafe",
  );
  assert.equal(
    typeof descriptor?.get,
    "function",
    "mapUnsafe must remain an accessor, not an eagerly copied value",
  );
  assert.equal(first.mapUnsafe.get(key.key), "first");
  assert.equal(second.mapUnsafe.get(key.key), "second");
  assert.equal(implementation.empty().mapUnsafe.size, 0);
  assert.equal(
    implementation.merge(first, second).mapUnsafe.get(key.key),
    "second",
  );
};

void test("installed Effect Context keeps its receiver-bound accessor", () => {
  assertReceiverBoundAccessor(Context);
});

void test("unconfigured Expo preset remains a discriminating negative control", () =>
  Effect.runPromise(
    transformedContext(false).pipe(
      Effect.map((context) => {
        assert.equal(context.empty().mapUnsafe, undefined);
      }),
    ),
  ));

void test("configured Expo web transform preserves Effect Context accessors", () =>
  Effect.runPromise(
    transformedContext(true).pipe(Effect.map(assertReceiverBoundAccessor)),
  ));

void test("Babel override excludes native transforms and files outside Effect", () => {
  const web = loadConfig({ caller: (read) => read({ platform: "web" }) });
  assert.equal(web.overrides.length, 1);
  const override = web.overrides[0];
  assert.ok(override);
  assert.equal(override.assumptions.setSpreadProperties, false);
  assert.equal(override.test(contextPath), true);
  assert.equal(
    override.test(join(dirname(contextPath), "internal", "effect.js")),
    true,
  );
  assert.equal(override.test(fileURLToPath(import.meta.url)), false);
  assert.equal(
    override.test(
      join(
        dirname(dirname(contextPath)),
        "..",
        "effect-other",
        "dist",
        "Context.js",
      ),
    ),
    false,
  );
  assert.deepEqual(
    loadConfig({ caller: (read) => read({ platform: "ios" }) }).overrides,
    [],
  );
  assert.deepEqual(
    loadConfig({ caller: (read) => read({ platform: "android" }) }).overrides,
    [],
  );
});

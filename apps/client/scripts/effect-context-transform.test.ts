import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";

import { Context, Effect } from "effect";
import type * as EffectContext from "effect/Context";

type ContextModule = typeof EffectContext;
type FixtureModule = { exports: ContextModule };
type EvaluateModule = (
  require: NodeJS.Require,
  module: FixtureModule,
  exports: ContextModule,
) => void;
type SyntaxNode = {
  readonly kind?: string;
  readonly properties?: readonly SyntaxNode[];
  readonly type?: string;
};

const require = createRequire(import.meta.url);
const expoRequire = createRequire(require.resolve("expo/package.json"));
const contextPath = require.resolve("effect/Context");
const contextRequire = createRequire(contextPath);
const effectDistribution = dirname(contextPath);
const presetPath = expoRequire.resolve("babel-preset-expo");
const babel = require("@babel/core") as {
  readonly parseSync: (source: string, options: object) => null | SyntaxNode;
  readonly transformSync: (
    source: string,
    options: object,
  ) => null | { readonly code?: null | string };
};

// The client has no Babel configuration, so Expo applies this preset alone.
const transformOptions = (platform: "ios" | "web") => ({
  babelrc: false,
  caller: {
    bundler: "metro",
    isDev: false,
    isServer: false,
    name: "metro",
    platform,
    supportsStaticESM: false,
  },
  configFile: false,
  filename: contextPath,
  presets: [[presetPath, { reanimated: false, worklets: false }]],
});

const transformedContext = (platform: "ios" | "web") =>
  Effect.gen(function* () {
    const source = yield* Effect.tryPromise(() =>
      readFile(contextPath, "utf8"),
    );
    return yield* Effect.try(() => {
      const result = babel.transformSync(source, transformOptions(platform));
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

const isAccessor = (node: SyntaxNode) =>
  node.type === "ObjectMethod" && (node.kind === "get" || node.kind === "set");

/**
 * Whether an object literal declares an accessor after a spread. Expo's loose
 * spread turns such a literal into `Object.assign`, which reads the accessor
 * instead of copying it; Effect 4.0.0-beta.106 had one, in `Context`.
 */
const spreadsBeforeAccessor = (node: SyntaxNode) => {
  const properties = node.properties ?? [];
  const spread = properties.findIndex(
    (property) => property.type === "SpreadElement",
  );
  return spread >= 0 && properties.slice(spread + 1).some(isAccessor);
};

const isSyntaxNode = (value: unknown): value is SyntaxNode =>
  typeof value === "object" && value !== null;

const childNodes = (node: SyntaxNode): readonly SyntaxNode[] =>
  Object.values(node).flatMap((value: unknown) =>
    (Array.isArray(value) ? value : [value]).filter(isSyntaxNode),
  );

const countSpreadAccessors = (node: SyntaxNode): number =>
  (node.type === "ObjectExpression" && spreadsBeforeAccessor(node) ? 1 : 0) +
  childNodes(node).reduce(
    (total, child) => total + countSpreadAccessors(child),
    0,
  );

const effectModules = Effect.tryPromise(() =>
  readdir(effectDistribution, { recursive: true }),
).pipe(
  Effect.map((paths) =>
    paths
      .filter((path) => path.endsWith(".js"))
      .map((path) => join(effectDistribution, path)),
  ),
);

void test("installed Effect Context keeps its receiver-bound accessor", () => {
  assertReceiverBoundAccessor(Context);
});

void test("Expo web preset preserves Effect Context accessors", () =>
  Effect.runPromise(
    transformedContext("web").pipe(Effect.map(assertReceiverBoundAccessor)),
  ));

void test("Expo native preset preserves Effect Context accessors", () =>
  Effect.runPromise(
    transformedContext("ios").pipe(Effect.map(assertReceiverBoundAccessor)),
  ));

void test("installed Effect declares no accessor after an object spread", () =>
  Effect.runPromise(
    effectModules.pipe(
      Effect.flatMap((paths) =>
        Effect.forEach(paths, (path) =>
          Effect.tryPromise(() => readFile(path, "utf8")).pipe(
            Effect.map((source) => {
              const program = babel.parseSync(source, {
                babelrc: false,
                configFile: false,
                filename: path,
                sourceType: "module",
              });
              return program === null ? 0 : countSpreadAccessors(program);
            }),
          ),
        ),
      ),
      Effect.map((counts) => {
        assert.ok(counts.length > 0);
        assert.equal(
          counts.reduce((total, count) => total + count, 0),
          0,
        );
      }),
    ),
  ));

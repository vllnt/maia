import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { inspectProtocolPublicDeclarations } from "./verify-protocol-public-declarations.mjs";

/** @param {(root: string) => void} run */
const withDeclarationGraph = (run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-protocol-declarations-"));
  try {
    mkdirSync(join(root, "dist"));
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("accepts a transport-neutral public declaration graph", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    writeFileSync(
      join(distribution, "index.d.ts"),
      'export type { RuntimeSchema } from "./runtime-schema.js";\n',
    );
    writeFileSync(
      join(distribution, "runtime-schema.d.ts"),
      "export type RuntimeSchema<T> = { parse(input: unknown): T };\n",
    );

    assert.deepEqual(
      inspectProtocolPublicDeclarations(join(distribution, "index.d.ts")),
      [],
    );
  });
});

void test("rejects transitive Effect and Zod declaration leakage", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    writeFileSync(
      join(distribution, "index.d.ts"),
      'export * from "./schema.js";\n',
    );
    writeFileSync(
      join(distribution, "schema.d.ts"),
      'import type * as Schema from "effect/Schema";\nexport type Legacy = import("zod").ZodType;\nexport declare const schema: Schema.Schema<unknown>;\n',
    );

    assert.deepEqual(
      inspectProtocolPublicDeclarations(join(distribution, "index.d.ts")),
      [
        "schema.d.ts: public declarations expose effect/Schema",
        "schema.d.ts: public declarations expose zod",
      ],
    );
  });
});

void test("keeps scalar exports separate from private Effect declarations", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    const entry = join(distribution, "index.d.ts");
    const catalog = 'export declare const VERSION = "directory/v1";\n';
    writeFileSync(join(distribution, "catalog.d.ts"), catalog);
    writeFileSync(
      join(distribution, "schema.d.ts"),
      `import type * as Schema from "effect/Schema";\n${catalog}export declare const schema: Schema.Schema<unknown>;\n`,
    );
    writeFileSync(entry, 'export { VERSION } from "./schema.js";\n');
    assert.deepEqual(inspectProtocolPublicDeclarations(entry), [
      "schema.d.ts: public declarations expose effect/Schema",
    ]);

    writeFileSync(entry, 'export { VERSION } from "./catalog.js";\n');
    assert.deepEqual(inspectProtocolPublicDeclarations(entry), []);
  });
});

void test("traverses relative triple-slash declaration references", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    writeFileSync(
      join(distribution, "index.d.ts"),
      '/// <reference path="./private.d.ts" />\nexport type Public = string;\n',
    );
    writeFileSync(
      join(distribution, "private.d.ts"),
      'import type * as Schema from "effect/Schema";\nexport declare const schema: Schema.Schema<unknown>;\n',
    );

    assert.deepEqual(
      inspectProtocolPublicDeclarations(join(distribution, "index.d.ts")),
      ["private.d.ts: public declarations expose effect/Schema"],
    );
  });
});

void test("rejects Effect type-reference directives and scoped packages", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    writeFileSync(
      join(distribution, "index.d.ts"),
      '/// <reference types="@effect/platform" />\nexport type Public = string;\n',
    );

    assert.deepEqual(
      inspectProtocolPublicDeclarations(join(distribution, "index.d.ts")),
      ["index.d.ts: public declarations expose @effect/platform"],
    );
  });
});

void test("accepts 101 public declarations and rejects a 102nd", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    const entry = join(distribution, "index.d.ts");
    const imports = Array.from({ length: 101 }, (_, index) => {
      const name = `contract-${String(index)}`;
      writeFileSync(join(distribution, `${name}.d.ts`), "export {};\n");
      return `export * from "./${name}.js";\n`;
    });
    writeFileSync(entry, imports.slice(0, 100).join(""));
    assert.deepEqual(inspectProtocolPublicDeclarations(entry), []);

    writeFileSync(entry, imports.join(""));
    assert.deepEqual(inspectProtocolPublicDeclarations(entry), [
      "public declaration graph exceeds 101 files",
    ]);
  });
});

void test("fails closed on a missing public declaration", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    writeFileSync(
      join(distribution, "index.d.ts"),
      'export * from "./missing.js";\n',
    );

    assert.deepEqual(
      inspectProtocolPublicDeclarations(join(distribution, "index.d.ts")),
      ["missing.d.ts: declaration is missing"],
    );
  });
});

void test("verifies a nested subpath entry against its distribution root", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    mkdirSync(join(distribution, "feature"));
    const entry = join(distribution, "feature", "feature-registry.d.ts");
    writeFileSync(entry, 'export * from "../voice.js";\n');
    writeFileSync(
      join(distribution, "voice.d.ts"),
      'import type * as Schema from "effect/Schema";\nexport declare const schema: Schema.Schema<unknown>;\n',
    );

    assert.deepEqual(inspectProtocolPublicDeclarations(entry), [
      "feature-registry.d.ts: declaration import escapes its package root",
    ]);
    assert.deepEqual(inspectProtocolPublicDeclarations(entry, distribution), [
      "voice.d.ts: public declarations expose effect/Schema",
    ]);
    assert.deepEqual(
      inspectProtocolPublicDeclarations(entry, join(distribution, "voice")),
      [`${entry}: declaration entry is outside its package root`],
    );
  });
});

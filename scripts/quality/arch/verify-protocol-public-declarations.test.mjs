import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import {
  inspectProtocolPackage,
  inspectProtocolPublicDeclarations,
  maximumGraphBytesByExport,
  maximumGraphFilesByExport,
  measureProtocolDeclarationGraph,
} from "./verify-protocol-public-declarations.mjs";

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

void test("measures the files and bytes an entry's declaration graph reaches", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    const index = 'export * from "./a.js";\nexport * from "./b.js";\n';
    const a = 'export * from "./b.js";\nexport type A = 1;\n';
    const b = "export type B = 2;\n";
    writeFileSync(join(distribution, "index.d.ts"), index);
    writeFileSync(join(distribution, "a.d.ts"), a);
    writeFileSync(join(distribution, "b.d.ts"), b);
    writeFileSync(join(distribution, "unreached.d.ts"), b);

    assert.deepEqual(
      measureProtocolDeclarationGraph(join(distribution, "index.d.ts")),
      { bytes: index.length + a.length + b.length, files: 3 },
    );
  });
});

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

void test("accepts a graph at its file ceiling and rejects one more file", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    const entry = join(distribution, "index.d.ts");
    const imports = Array.from({ length: 3 }, (_, index) => {
      const name = `contract-${String(index)}`;
      writeFileSync(join(distribution, `${name}.d.ts`), "export {};\n");
      return `export * from "./${name}.js";\n`;
    });
    writeFileSync(entry, imports.slice(0, 2).join(""));
    assert.deepEqual(
      inspectProtocolPublicDeclarations(entry, distribution, { files: 3 }),
      [],
    );

    writeFileSync(entry, imports.join(""));
    assert.deepEqual(
      inspectProtocolPublicDeclarations(entry, distribution, { files: 3 }),
      ["public declaration graph exceeds 3 files"],
    );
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
    const entry = join(distribution, "feature", "index.d.ts");
    writeFileSync(entry, 'export * from "../voice.js";\n');
    writeFileSync(
      join(distribution, "voice.d.ts"),
      'import type * as Schema from "effect/Schema";\nexport declare const schema: Schema.Schema<unknown>;\n',
    );

    assert.deepEqual(inspectProtocolPublicDeclarations(entry), [
      "index.d.ts: declaration import escapes its package root",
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

/** @param {string} root @param {Readonly<Record<string, string>>} exports */
const writePackage = (root, exports) => {
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      exports: Object.fromEntries(
        Object.entries(exports).map(([key, types]) => [key, { types }]),
      ),
    }),
  );
};

void test("accepts a graph at its byte ceiling and rejects one byte less", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    const entry = join(distribution, "index.d.ts");
    const content = "export {};\n";
    writeFileSync(entry, content);
    assert.deepEqual(
      inspectProtocolPublicDeclarations(entry, distribution, {
        bytes: content.length,
      }),
      [],
    );
    assert.deepEqual(
      inspectProtocolPublicDeclarations(entry, distribution, {
        bytes: content.length - 1,
      }),
      [`public declaration graph exceeds ${String(content.length - 1)} bytes`],
    );
  });
});

void test("gives an export its own byte ceiling and keeps the shared one for the rest", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    writeFileSync(join(distribution, "index.d.ts"), "export {};\n");
    writeFileSync(join(distribution, "relay.d.ts"), "export {};\n");
    writePackage(root, {
      ["."]: "./dist/index.d.ts",
      ["./relay"]: "./dist/relay.d.ts",
    });

    assert.deepEqual(
      inspectProtocolPackage(root, { ["."]: 1, ["./relay"]: 1 }, { ["."]: 1 }),
      [".: public declaration graph exceeds 1 bytes"],
    );
  });
});

void test("checks every package export against its own ceiling", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    mkdirSync(join(distribution, "voice"));
    writeFileSync(
      join(distribution, "index.d.ts"),
      'export * from "./a.js";\n',
    );
    writeFileSync(join(distribution, "a.d.ts"), "export {};\n");
    writeFileSync(
      join(distribution, "voice", "relay.d.ts"),
      'export * from "../a.js";\n',
    );
    writePackage(root, {
      ["."]: "./dist/index.d.ts",
      ["./relay"]: "./dist/voice/relay.d.ts",
      ["./unbounded"]: "./dist/a.d.ts",
    });

    assert.deepEqual(
      inspectProtocolPackage(root, { ["."]: 2, ["./gone"]: 1, ["./relay"]: 1 }),
      [
        "./relay: public declaration graph exceeds 1 files",
        "./unbounded: export has no declaration graph ceiling",
        "./gone: ceiling names no package export",
      ],
    );
  });
});

void test("rejects a scope entry that reaches Effect even when no export imports it", () => {
  withDeclarationGraph((root) => {
    const distribution = join(root, "dist");
    mkdirSync(join(distribution, "session"));
    writeFileSync(join(distribution, "index.d.ts"), "export {};\n");
    writeFileSync(
      join(distribution, "session", "index.d.ts"),
      'export * from "./effect-schema.js";\n',
    );
    writeFileSync(
      join(distribution, "session", "effect-schema.d.ts"),
      'import type * as Schema from "effect/Schema";\nexport declare const schema: Schema.Schema<unknown>;\n',
    );
    writePackage(root, { ["."]: "./dist/index.d.ts" });

    assert.deepEqual(inspectProtocolPackage(root, { ["."]: 1 }), [
      "scope entry session/index.d.ts: session/effect-schema.d.ts: public declarations expose effect/Schema",
    ]);
  });
});

void test("sets a declaration ceiling for exactly the protocol package exports", () => {
  const manifest = /** @type {{ exports: Record<string, unknown> }} */ (
    JSON.parse(
      readFileSync(
        join(repositoryRoot, "packages/protocol/package.json"),
        "utf8",
      ),
    )
  );
  assert.deepEqual(
    Object.keys(maximumGraphFilesByExport).toSorted(),
    Object.keys(manifest.exports).toSorted(),
  );
});

void test("only the package entry has its own byte ceiling", () => {
  assert.deepEqual(Object.keys(maximumGraphBytesByExport), ["."]);
});

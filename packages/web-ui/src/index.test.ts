import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import * as web from "./index.js";

/** The packages the web bundle may import with their subpaths; relative paths stay inside the package. */
const WITH_SUBPATHS = ["@maiaos/client-core", "effect", "react", "react-dom"];
/** The packages the bundle imports by their root: the SDK's subpaths hold the Node transport. */
const ROOT_ONLY = new Set(["@maiaos/sdk", "@vllnt/ui-core"]);

const stringOf = (node: ts.Node | undefined): string | undefined =>
  node !== undefined && ts.isStringLiteral(node) ? node.text : undefined;

/** The module that an import, a re-export, a type import, a `require` call or an `import()` call names; any other node names none. */
const moduleOf = (node: ts.Node): string | undefined => {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return stringOf(node.moduleSpecifier);
  if (ts.isExternalModuleReference(node)) return stringOf(node.expression);
  if (ts.isImportTypeNode(node))
    return ts.isLiteralTypeNode(node.argument)
      ? stringOf(node.argument.literal)
      : undefined;
  if (!ts.isCallExpression(node)) return undefined;
  const { expression } = node;
  const loads =
    expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(expression) && expression.text === "require");
  return loads ? stringOf(node.arguments[0]) : undefined;
};

/**
 * The module specifiers a source text imports, re-exports, loads on demand or
 * requires, read from its syntax tree: a comment, a string or the text of an
 * element that says `import` or `from` names none. The extension of
 * `fileName` picks the dialect, so a `.ts` file does not parse as JSX.
 */
const specifiersOf = (source: string, fileName: string): string[] => {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const specifier = moduleOf(node);
    if (specifier !== undefined) found.push(specifier);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest));
  return found;
};

/** The specifiers a browser build of this package may not bundle; a snippet parses as TSX. */
const forbiddenIn = (source: string, fileName = "snippet.tsx"): string[] =>
  specifiersOf(source, fileName).filter(
    (specifier) =>
      !specifier.startsWith(".") &&
      !ROOT_ONLY.has(specifier) &&
      !WITH_SUBPATHS.some(
        (name) => specifier === name || specifier.startsWith(`${name}/`),
      ),
  );

const sources = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });

describe("the package's public surface", () => {
  it("is the shell, the host provider and the host hook", () => {
    expect(Object.keys(web).sort()).toEqual([
      "AppShell",
      "MaiaHost",
      "useHost",
    ]);
  });
});

describe("the package's imports", () => {
  it.each([
    'import { readFile } from "node:fs";',
    'import { View } from "react-native";',
    'import { Stack } from "expo-router";',
    'import { invoke } from "@tauri-apps/api/core";',
    'import Link from "next/link";',
    'import { app } from "electron";',
    'import express from "express";',
    'import { connectNodeApi } from "@maiaos/sdk/node";',
    'import fastify from "fastify";',
    'const lazy = await import("node:path");',
  ])("recognizes a module a browser build cannot bundle: %s", (bad) => {
    expect(forbiddenIn(bad)).toHaveLength(1);
  });

  it.each([
    '<li className="routine-import" id="routine">Routine</li>',
    '<li className="import" title="x">Routine</li>',
    '// The screen used to say: import { readFile } from "node:fs";',
    '/* import { View } from "react-native"; */\nexport const A = 1;',
    '/**\n * Moved from "next/link" to the shell.\n */\nexport const B = 2;',
    "const copy = 'Copied from \"node:fs\" on purpose';",
    'const copy = `Run import "node:fs" by hand`;',
    'const html = <p>Do not import "node:fs" here</p>;',
  ])("skips a module named in a comment, a string or text: %s", (source) => {
    expect(forbiddenIn(source)).toEqual([]);
  });

  it.each([
    'export { View } from "react-native";',
    'export * from "node:fs";',
    'import type { Stat } from "node:fs";',
    'import "node:fs";',
    'import fs = require("node:fs");',
    'const fs = require("node:fs");',
    'type Fs = typeof import("node:fs");',
    '// a comment first\nimport { invoke } from "@tauri-apps/api/core";',
  ])(
    "recognizes a forbidden module after the text a scan could trip on: %s",
    (bad) => {
      expect(forbiddenIn(bad)).toHaveLength(1);
    },
  );

  it("accepts the modules the bundle may import", () => {
    expect(
      forbiddenIn(
        'import { useState } from "react";\nimport { Effect } from "effect";\nimport { x } from "../host/index.js";\nimport type { RoutineFire } from "@maiaos/sdk";',
      ),
    ).toEqual([]);
  });

  it("stay inside react, react-dom, effect, client-core, the SDK root and ui-core", () => {
    const root = fileURLToPath(new URL(".", import.meta.url));
    const files = sources(root);
    expect(files.length).toBeGreaterThan(10);
    const violations = files.flatMap((file) =>
      forbiddenIn(readFileSync(file, "utf8"), file).map(
        (specifier) => `${file.slice(root.length)} imports ${specifier}`,
      ),
    );
    expect(violations).toEqual([]);
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import * as web from "./index.js";

/** The packages the web bundle may import with their subpaths; relative paths stay inside the package. */
const WITH_SUBPATHS = ["@maiaos/client-core", "effect", "react", "react-dom"];
/** The packages the bundle imports by their root: the SDK's subpaths hold the Node transport. */
const ROOT_ONLY = new Set(["@maiaos/sdk", "@vllnt/ui-core"]);

const IMPORTS =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/gu;

/** The module specifiers a source text imports, re-exports, loads on demand or requires. */
const specifiersOf = (source: string): string[] =>
  [...source.matchAll(IMPORTS)].map(([, specifier]) => String(specifier));

/** The specifiers a browser build of this package may not bundle. */
const forbiddenIn = (source: string): string[] =>
  specifiersOf(source).filter(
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
      forbiddenIn(readFileSync(file, "utf8")).map(
        (specifier) => `${file.slice(root.length)} imports ${specifier}`,
      ),
    );
    expect(violations).toEqual([]);
  });
});

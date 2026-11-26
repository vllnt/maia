import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** Static imports and re-exports at the start of a line, side-effect imports and dynamic imports. */
const IMPORTS = [
  /^(?:import|export)\s[^;]*?\sfrom\s*"([^"]+)"/gmu,
  /^import\s*"([^"]+)"/gmu,
  /\bimport\(\s*"([^"]+)"\s*\)/gu,
];

/** The package's dependency that is no Maia package and is safe in a browser. */
const BROWSER_SAFE_PACKAGES = new Set(["effect"]);

const isBuiltin = (specifier: string) =>
  specifier.startsWith("node:") ||
  builtinModules.includes(specifier.split("/")[0] ?? "");

const isFollowed = (specifier: string) =>
  specifier.startsWith(".") || specifier.startsWith("@maiaos/");

const packageOf = (specifier: string) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

/**
 * Every built-in a module reaches through its relative and `@maiaos/*`
 * imports, each as `importer -> specifier`, and any other package it names.
 */
const reach = (entry: string) => {
  const seen = new Set<string>();
  const found: string[] = [];
  const visit = (url: string): void => {
    if (seen.has(url)) return;
    seen.add(url);
    const source = readFileSync(fileURLToPath(url), "utf8");
    IMPORTS.flatMap((pattern) =>
      [...source.matchAll(pattern)].map(([, specifier = ""]) => specifier),
    ).forEach((specifier) => {
      if (isBuiltin(specifier)) found.push(`${url} -> ${specifier}`);
      else if (isFollowed(specifier))
        visit(
          specifier.startsWith(".")
            ? new URL(specifier, url).href
            : import.meta.resolve(specifier),
        );
      else if (!BROWSER_SAFE_PACKAGES.has(packageOf(specifier)))
        found.push(`${url} -> ${specifier}`);
    });
  };
  visit(new URL(entry, import.meta.url).href);
  return found;
};

void test("the browser Effect entry, Effect client included, reaches no Node built-in", () => {
  assert.deepEqual(reach("./effect.js"), []);
});

void test("the import walk finds the built-ins of the Node entry, so an empty answer means something", () => {
  assert.ok(
    reach("../node/effect.js").some((edge) => edge.endsWith("node:fs")),
  );
});

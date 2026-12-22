/**
 * The web side of surface parity (D-354): which protocol operations the
 * web app calls, and which ones an empty state names instead. It writes
 * `src/surface/placements.generated.json`; `src/surface/surface.test.ts`
 * holds the rules over it, and the runtime's registry-parity check reads
 * its `live` keys.
 *
 * Run `pnpm --filter @maiaos/web surface:map`, then commit the file.
 *
 * What counts:
 * - live: a `client.<sdkOperation>(…)` or `client.call("<method>", …)` in
 *   `src/` (tests and `testing/` left out), resolved through the registry's
 *   `sdk.operation` the way the paired-call guard in
 *   `src/connection/index.test.ts` resolves it.
 * - named and proposed: string-literal arrays under a JSX attribute or an
 *   object property called `ops` (registry methods) or `proposed` (names
 *   of operations the registry lacks), such as
 *   `<NotOffered ops={["receipt.list"]} proposed={["audit.export"]} … />`.
 *   `src/` keeps both names for this map.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { format, resolveConfig } from "prettier";
import ts from "typescript";

const SOURCE = resolve(import.meta.dirname, "../../src");

/** The committed map, beside the data the rules read. */
export const PLACEMENTS_FILE = join(
  SOURCE,
  "surface",
  "placements.generated.json",
);

/** Operation (or proposed name) → the `src/`-relative files that hold it. */
type Sites = Readonly<Record<string, readonly string[]>>;

export type Placements = {
  /** Operations the web calls. */
  readonly live: Sites;
  /** Operations an empty state names instead of calling (`ops`). */
  readonly named: Sites;
  /** Operations an empty state asks for that the registry lacks (`proposed`). */
  readonly proposed: Sites;
};

type Site = {
  readonly file: string;
  readonly key: keyof Placements;
  readonly name: string;
};

const sourceFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return entry.name === "testing" ? [] : sourceFiles(path);
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });

/** The registry methods `client.<operation>(first, …)` reaches. */
const methodsOf = (
  operation: string,
  first: ts.Expression | undefined,
): readonly string[] => {
  if (operation === "call")
    return first !== undefined && ts.isStringLiteral(first) ? [first.text] : [];
  return MAIA_FEATURE_OPERATIONS.filter(
    ({ sdk }) =>
      sdk !== false &&
      sdk.client === "local-node" &&
      sdk.operation === operation,
  ).map(({ method }) => method);
};

/** The live sites of a `client.<operation>(…)` call, if `node` is one. */
const callSites = (node: ts.Node, file: string): readonly Site[] =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "client"
    ? methodsOf(node.expression.name.text, node.arguments[0]).map((name) => ({
        file,
        key: "live",
        name,
      }))
    : [];

/** The name and value of `ops={…}` or `ops: …`, if `node` is either form. */
const entryOf = (node: ts.Node): readonly [string, ts.Expression?] => {
  if (ts.isJsxAttribute(node)) {
    const value = node.initializer;
    return [
      node.name.getText(),
      value !== undefined && ts.isJsxExpression(value)
        ? value.expression
        : undefined,
    ];
  }
  return ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)
    ? [node.name.text, node.initializer]
    : [""];
};

const namesIn = (list: ts.Expression, file: string): readonly string[] => {
  const literal = ts.isAsExpression(list) ? list.expression : list;
  const names = ts.isArrayLiteralExpression(literal)
    ? literal.elements.map((element) =>
        ts.isStringLiteral(element) ? element.text : undefined,
      )
    : [undefined];
  if (names.includes(undefined))
    throw new Error(
      `${file}: an ops or proposed list must be an array of string literals, such as ops={["receipt.list"]}, so surface:map can read it.`,
    );
  return names.filter((name) => name !== undefined);
};

/** The named or proposed sites of an `ops` or `proposed` list, if `node` is one. */
const listSites = (node: ts.Node, file: string): readonly Site[] => {
  const [key, value] = entryOf(node);
  if ((key !== "ops" && key !== "proposed") || value === undefined) return [];
  return namesIn(value, file).map((name) => ({
    file,
    key: key === "ops" ? "named" : "proposed",
    name,
  }));
};

const sitesIn = (path: string): readonly Site[] => {
  const file = relative(SOURCE, path);
  const visit = (node: ts.Node): readonly Site[] => [
    ...callSites(node, file),
    ...listSites(node, file),
    ...node.getChildren().flatMap(visit),
  ];
  return visit(
    ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    ),
  );
};

const sitesOf = (sites: readonly Site[], key: keyof Placements): Sites => {
  const mine = sites.filter((site) => site.key === key);
  return Object.fromEntries(
    [...new Set(mine.map(({ name }) => name))]
      .sort((a, b) => a.localeCompare(b))
      .map((name) => [
        name,
        [
          ...new Set(
            mine.filter((site) => site.name === name).map(({ file }) => file),
          ),
        ].sort(),
      ]),
  );
};

/** The map as the sources read now. */
export const surfaceMap = (): Placements => {
  const sites = sourceFiles(SOURCE).flatMap(sitesIn);
  return {
    live: sitesOf(sites, "live"),
    named: sitesOf(sites, "named"),
    proposed: sitesOf(sites, "proposed"),
  };
};

if (import.meta.main) {
  const options = await resolveConfig(PLACEMENTS_FILE);
  writeFileSync(
    PLACEMENTS_FILE,
    await format(JSON.stringify(surfaceMap()), {
      ...options,
      filepath: PLACEMENTS_FILE,
    }),
  );
}

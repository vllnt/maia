import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { runTestCli } from "../testing/cli.js";

/**
 * B7: the help of every leaf in `qualified-leaves.json` is current. A leaf's
 * `--help --json` is its record in `maia help --json`, the source of the
 * `cli-help.json` release asset, plus the typed arguments that the leaf's own
 * page carries and the whole tree leaves out. The tooling check
 * `scripts/quality/cli/cli-qualification.mjs` reads the same list for the leaf
 * tests and fails if this test goes away.
 */

type Page = {
  readonly args?: unknown;
  readonly children?: readonly Page[];
  readonly commands?: readonly Page[];
  readonly forms?: readonly Page[];
  readonly name?: string;
};

const LEAVES = (
  JSON.parse(
    readFileSync(
      new URL("../../qualified-leaves.json", import.meta.url),
      "utf8",
    ),
  ) as { readonly leaves: readonly { readonly leaf: string }[] }
).leaves.map(({ leaf }) => leaf);

/** The fields of a page that the whole tree does not record: its envelope and typed arguments. */
const PAGE_FIELDS = new Set(["args", "command", "path", "version"]);
/** A child on a page is one level deep, and the whole tree nests it: these fields compare. */
const CHILD_FIELDS = new Set(["availability", "kind", "name", "summary"]);

const keep = (page: Page, wanted: (field: string) => boolean): Page =>
  Object.fromEntries(Object.entries(page).filter(([field]) => wanted(field)));

/** What the whole tree records of a node, taken from a page of that node. */
const recorded = (page: Page): Page => ({
  ...keep(page, (field) => !PAGE_FIELDS.has(field) && field !== "children"),
  ...(page.children === undefined
    ? {}
    : {
        children: page.children.map((child) =>
          keep(child, (field) => CHILD_FIELDS.has(field)),
        ),
      }),
  ...(page.forms === undefined
    ? {}
    : {
        forms: page.forms.map((form) =>
          keep(form, (field) => field !== "args"),
        ),
      }),
});

/** The result of one JSON help invocation. */
const helpResult = async (arguments_: readonly string[]): Promise<Page> => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const code = await runTestCli(arguments_, "0.0.0", {
    stderr(text) {
      stderr.push(text);
    },
    stdout(text) {
      stdout.push(text);
    },
  });
  assert.equal(code, 0, `maia ${arguments_.join(" ")} exits 0`);
  assert.deepEqual(stderr, [], `maia ${arguments_.join(" ")} writes no error`);
  return (JSON.parse(stdout.join("")) as { readonly result: Page }).result;
};

/** A leaf's record in the whole tree, found by its path. */
const recordOf = (
  level: readonly Page[],
  path: readonly string[],
): Page | undefined => {
  const [name, ...rest] = path;
  const found = level.find((child) => child.name === name);
  return rest.length === 0 ? found : recordOf(found?.children ?? [], rest);
};

/** The fields in which a leaf's page differs from its record, or why it has none. */
const staleFields = (page: Page, record: Page | undefined): string[] => {
  if (record === undefined) return ["no record in maia help --json"];
  const [left, right] = [recorded(page), recorded(record)];
  const forms = page.forms ?? [];
  const typed =
    forms.length === 0
      ? page.args !== undefined
      : forms.every((form) => form.args !== undefined);
  const differing = [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter(
      (field) =>
        !isDeepStrictEqual(Reflect.get(left, field), Reflect.get(right, field)),
    )
    .toSorted();
  return typed ? differing : [...differing, "args"];
};

void test("every listed leaf's --help --json is its record in maia help --json plus its typed arguments", async () => {
  assert.ok(LEAVES.length > 0, "the list names leaves");
  const tree = await helpResult(["help", "--json"]);
  const stale = await Promise.all(
    LEAVES.map(async (leaf) => {
      const page = await helpResult([...leaf.split(" "), "--help", "--json"]);
      const fields = staleFields(
        page,
        recordOf(tree.commands ?? [], leaf.split(" ")),
      );
      return fields.length === 0
        ? []
        : [
            `maia ${leaf}: --help --json differs from its record in maia help --json at ${fields.join(", ")}`,
          ];
    }),
  );
  assert.deepEqual(stale.flat(), []);
});

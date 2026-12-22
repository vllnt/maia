import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { initializeFixtureRepository } from "../lib/process.mjs";

import {
  assertDirectivesReadable,
  baselinePath,
  countEscapes,
  escapeFindings,
  escapesIn,
  prunedBaseline,
} from "./type-escapes.mjs";

const fix =
  "decode the value with an Effect Schema or a typed guard instead (docs/contributing/development.mdx#type-escapes)";

void test("each kind of escape counts once, where the parser finds it", () => {
  const source = [
    "const a = value as unknown as Port;",
    "const b = <Port>(<unknown>value);",
    "const c = (value as unknown) as Port;",
    "const d = value as any;",
    "const e = value as unknown as any;",
    "export const f = (input: any): Array<any> => input;",
    "// @ts-ignore",
    "const g: number = 'text';",
    "/// @ts-expect-error a negative type test",
    "const h: number = 'text';",
    "/* the next line fails on purpose",
    "   @ts-expect-error */",
    "const i: number = 'text';",
    "",
  ].join("\n");
  assert.deepEqual(escapesIn("a.ts", source), {
    "@ts-expect-error": 2,
    "@ts-ignore": 1,
    "as any": 2,
    "as unknown as": 4,
    "explicit any": 2,
  });
  assert.deepEqual(escapesIn("b.ts", "// @ts-nocheck\nexport {};\n"), {
    "@ts-nocheck": 1,
  });
});

void test("a comment or a string that names an escape is not one", () => {
  const source = [
    "// Never write `value as unknown as Port`; see the @ts-ignore notes.",
    "/** Accepts any input. */",
    'export const text = "as any // @ts-ignore";',
    "export const cast = (value: unknown): string => String(value);",
    "",
  ].join("\n");
  assert.deepEqual(escapesIn("c.ts", source), {});
  assert.deepEqual(
    escapesIn(
      "d.tsx",
      "export const e = <div>{value as unknown as string}</div>;\n",
    ),
    { "as unknown as": 1 },
  );
});

const failing = "const n: number = 'text';";

void test("every directive the compiler obeys counts, wherever it sits", () => {
  /** @type {ReadonlyArray<readonly [string, string, string]>} */
  const counted = [
    ["a.ts", `const a = 1; // @ts-ignore\n${failing}\n`, "@ts-ignore"],
    [
      "b.ts",
      `const a = 1; /* @ts-expect-error */\n${failing}\n`,
      "@ts-expect-error",
    ],
    ["c.ts", `/**\n * @ts-ignore */\n${failing}\n`, "@ts-ignore"],
    [
      "d.ts",
      `/* reason\n   * @ts-expect-error */\n${failing}\n`,
      "@ts-expect-error",
    ],
    ["e.ts", `// @ts-ignorefoo\n${failing}\n`, "@ts-ignore"],
    ["f.ts", `// @TS-NOCHECK\n${failing}\n`, "@ts-nocheck"],
    [
      "g.tsx",
      `export const C = () => (\n  <div>\n    {/* @ts-ignore */}\n    <span />\n  </div>\n);\n`,
      "@ts-ignore",
    ],
  ];
  counted.forEach(([path, source, kind]) => {
    assert.deepEqual(escapesIn(path, source), { [kind]: 1 }, path);
  });
});

void test("a directive counts once where the parser looks ahead past it", () => {
  /** @type {ReadonlyArray<readonly [string, string, string]>} */
  const lookahead = [
    [
      "k.tsx",
      "export const C = () => <div\n  // @ts-ignore\n  title={1}\n/>;\n",
      "@ts-ignore",
    ],
    [
      "l.ts",
      "export const f = (\n  // @ts-ignore\n  a: number,\n) => a;\n",
      "@ts-ignore",
    ],
    [
      "m.ts",
      "export const g = () => ({\n  // @ts-expect-error\n  a: 1,\n});\n",
      "@ts-expect-error",
    ],
  ];
  lookahead.forEach(([path, source, kind]) => {
    assert.deepEqual(escapesIn(path, source), { [kind]: 1 }, path);
  });
});

void test("a directive the compiler ignores does not count", () => {
  assert.deepEqual(escapesIn("h.ts", `// @TS-IGNORE\n${failing}\n`), {});
  assert.deepEqual(
    escapesIn("i.tsx", "export const C = () => <div>// @ts-ignore</div>;\n"),
    {},
  );
  assert.doesNotThrow(assertDirectivesReadable);
});

void test("an assertion through parentheses, `!` or `satisfies` still counts", () => {
  const source = [
    "declare const v: string;",
    "export const a = v as (unknown) as number;",
    "export const b = (v as unknown satisfies unknown) as number;",
    "export const c = (v as unknown)! as number;",
    "export const d = v as (any);",
    "",
  ].join("\n");
  assert.deepEqual(escapesIn("j.ts", source), {
    "as any": 1,
    "as unknown as": 3,
  });
});

/** @param {Readonly<Record<string, Readonly<Record<string, number>>>>} files */
const baseline = (files) => ({
  files,
  schemaVersion: /** @type {const} */ (1),
});

void test("a new cast fails, naming the file, the escape and the fix", () => {
  assert.deepEqual(
    escapeFindings(baseline({ "a.ts": { "as unknown as": 1 } }), {
      "a.ts": { "as unknown as": 2 },
      "b.ts": { "as unknown as": 1 },
    }),
    [
      `a.ts: 2 \`as unknown as\` where the baseline allows 1; ${fix}`,
      `b.ts: 1 \`as unknown as\` where the baseline allows 0; ${fix}`,
    ],
  );
});

void test("a baseline entry dropped while its cast stays fails", () => {
  assert.deepEqual(
    escapeFindings(baseline({}), { "a.ts": { "@ts-expect-error": 1 } }),
    [`a.ts: 1 \`@ts-expect-error\` where the baseline allows 0; ${fix}`],
  );
});

void test("a baseline above the code asks for a prune, and the prune lowers it", () => {
  const before = baseline({
    "a.ts": { "as unknown as": 2 },
    "gone.ts": { "as any": 1 },
  });
  const counts = { "a.ts": { "as unknown as": 1 } };
  assert.deepEqual(escapeFindings(before, counts), [
    `${baselinePath}: a.ts has 1 \`as unknown as\`, the baseline 2; run "node scripts/quality/type-escapes.mjs --prune"`,
    `${baselinePath}: gone.ts has 0 \`as any\`, the baseline 1; run "node scripts/quality/type-escapes.mjs --prune"`,
  ]);
  const pruned = prunedBaseline(before, counts);
  assert.deepEqual(pruned, baseline(counts));
  assert.deepEqual(escapeFindings(pruned, counts), []);
});

void test("a prune keeps the date a pure split may carry entries until", () => {
  const dated = {
    ...baseline({ "a.ts": { "as any": 2 } }),
    splitsCarryBaselineUntil: "2027-01-31",
  };
  assert.deepEqual(prunedBaseline(dated, { "a.ts": { "as any": 1 } }), {
    ...baseline({ "a.ts": { "as any": 1 } }),
    splitsCarryBaselineUntil: "2027-01-31",
  });
});

void test("a prune refuses while a file holds a new escape", () => {
  assert.throws(
    () => prunedBaseline(baseline({}), { "a.ts": { "as any": 1 } }),
    /^Error: Refusing to prune; new escapes:\na\.ts: 1 `as any`/u,
  );
});

void test("the count reads every typed file git knows, tracked or new", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-type-escapes-"));
  /** @param {string} path @param {string} text */
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  try {
    initializeFixtureRepository(root);
    write("src/port.ts", "export const p = value as unknown as Port;\n");
    write("src/clean.ts", "export const c = 1;\n");
    write("src/notes.md", "value as unknown as Port\n");
    write("scripts/tool.mjs", "export const t = 1;\n");
    assert.deepEqual(countEscapes(root), {
      "src/port.ts": { "as unknown as": 1 },
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

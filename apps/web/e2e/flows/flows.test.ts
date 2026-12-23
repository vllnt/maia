import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { FLOWS, UNCOVERED } from "./flows.ts";

/** `UNCOVERED`'s entry count; lower it as flows get a test, never raise it. */
const BASELINE_SIZE = 15;

const E2E = join(import.meta.dirname, "..");
const ROUTES_FILE = join(
  E2E,
  "../src/preview-shell/frame/routes/address/address.ts",
);
const PLACEMENTS_FILE = join(E2E, "../src/surface/placements.generated.json");
const FLOW_TAG = "@flow:";

/** One `test(…)` declaration of a spec, read from its source. */
type SpecTest = {
  readonly at: string;
  readonly flows: readonly string[];
  /** False for `test.fixme`/`test.skip` declarations and unconditional skips. */
  readonly runnable: boolean;
};

/** The primitives' journeys drive the CLI, not a screen, so they name no flow. */
const NOT_SCREENS = join(E2E, "primitives");

const specFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (path === NOT_SCREENS) return [];
    if (entry.isDirectory()) return specFiles(path);
    return entry.name.endsWith(".spec.ts") ? [path] : [];
  });

const calleeOf = (call: ts.CallExpression) => call.expression.getText();
const isTitle = (node?: ts.Node) =>
  node !== undefined &&
  (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node));
const DESCRIBE = /^test\.describe(?:\.(?:only|parallel|serial))?$/u;
const DESCRIBE_OFF = /^test\.describe\.(?:fixme|skip)$/u;
const TEST = /^test(?:\.(?:fail|only|slow))?$/u;
const TEST_OFF = /^test\.(?:fixme|skip)$/u;

/** `test.skip()` / `test.fixme()` with no condition, or with a literal `true`. */
const isUnconditionalOff = (call: ts.CallExpression) =>
  TEST_OFF.test(calleeOf(call)) &&
  (call.arguments.length === 0 ||
    call.arguments[0]?.kind === ts.SyntaxKind.TrueKeyword);

/** The `@flow:` tags of a declaration's details argument (`{ tag }`). */
const tagsOf = (call: ts.CallExpression, at: string, problems: string[]) => {
  const details = call.arguments[1];
  if (details === undefined || !ts.isObjectLiteralExpression(details))
    return [];
  const tag = details.properties.find(
    (property) =>
      ts.isPropertyAssignment(property) && property.name.getText() === "tag",
  );
  if (tag === undefined || !ts.isPropertyAssignment(tag)) return [];
  const values = ts.isArrayLiteralExpression(tag.initializer)
    ? [...tag.initializer.elements]
    : [tag.initializer];
  return values.flatMap((value) => {
    if (!ts.isStringLiteralLike(value)) {
      problems.push(`${at}: a tag must be a string literal`);
      return [];
    }
    return value.text.startsWith(FLOW_TAG)
      ? [value.text.slice(FLOW_TAG.length)]
      : [];
  });
};

type Scope = { flows: readonly string[]; off: boolean };

/** Every test of one spec with the flows it and its describes carry. */
const testsOf = (file: string, problems: string[]): readonly SpecTest[] => {
  const name = relative(E2E, file);
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: { at: string; flows: readonly string[]; runnable: boolean }[] =
    [];
  // A scope turns off when an unconditional skip runs in it, wherever it sits.
  const visit = (
    node: ts.Node,
    scope: Scope,
    current?: { runnable: boolean },
  ) => {
    if (ts.isCallExpression(node)) {
      const callee = calleeOf(node);
      const at = `${name}:${String(source.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`;
      if (isUnconditionalOff(node)) {
        if (current === undefined) scope.off = true;
        else current.runnable = false;
      }
      const declares = isTitle(node.arguments[0]);
      if (declares && (DESCRIBE.test(callee) || DESCRIBE_OFF.test(callee))) {
        const inner: Scope = {
          flows: [...scope.flows, ...tagsOf(node, at, problems)],
          off: scope.off || DESCRIBE_OFF.test(callee),
        };
        const before = found.length;
        node.arguments.forEach((argument) => {
          visit(argument, inner);
        });
        if (inner.off)
          found.slice(before).forEach((test) => {
            test.runnable = false;
          });
        return;
      }
      if (declares && (TEST.test(callee) || TEST_OFF.test(callee))) {
        const test = {
          at,
          flows: [...scope.flows, ...tagsOf(node, at, problems)],
          runnable: !scope.off && !TEST_OFF.test(callee),
        };
        found.push(test);
        node.arguments.forEach((argument) => {
          visit(argument, scope, test);
        });
        return;
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child, scope, current);
    });
  };
  const root: Scope = { flows: [], off: false };
  visit(source, root);
  if (root.off)
    found.forEach((test) => {
      test.runnable = false;
    });
  return found;
};

/** The `kind` literals of the `Route` union. */
const routeKinds = (): readonly string[] => {
  const source = ts.createSourceFile(
    ROUTES_FILE,
    readFileSync(ROUTES_FILE, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const route = source.statements.find(
    (statement): statement is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(statement) && statement.name.text === "Route",
  );
  if (route === undefined) throw new Error("address.ts has no Route type.");
  const kinds: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isPropertySignature(node) &&
      node.name.getText() === "kind" &&
      node.type !== undefined &&
      ts.isLiteralTypeNode(node.type) &&
      ts.isStringLiteral(node.type.literal)
    )
      kinds.push(node.type.literal.text);
    ts.forEachChild(node, visit);
  };
  visit(route.type);
  return kinds;
};

const PROBLEMS: string[] = [];
const TESTS = specFiles(E2E).flatMap((file) => testsOf(file, PROBLEMS));
const FLOW_IDS = new Set(FLOWS.map(({ id }) => id));
const LIVE = Object.keys(
  (
    JSON.parse(readFileSync(PLACEMENTS_FILE, "utf8")) as {
      readonly live: Record<string, unknown>;
    }
  ).live,
);
const runnableFlows = new Set(
  TESTS.filter(({ runnable }) => runnable).flatMap(({ flows }) => flows),
);
const taggedFlows = new Set(TESTS.flatMap(({ flows }) => flows));

describe("e2e flows (flows.ts): the denominator of 100% e2e", () => {
  it("reads the specs: one or more tests, and only literal tags", () => {
    expect(TESTS.length).toBeGreaterThan(0);
    expect(PROBLEMS).toStrictEqual([]);
  });

  it("flows have unique ids and name hosts and viewports", () => {
    expect(FLOW_IDS.size, "a flow id repeats in e2e/flows/flows.ts").toBe(
      FLOWS.length,
    );
    expect(
      FLOWS.filter(
        ({ hosts, viewports }) => hosts.length === 0 || viewports.length === 0,
      ).map(({ id }) => id),
      "these flows name no host or no viewport",
    ).toStrictEqual([]);
  });

  it("a flow the mobile shell hosts runs at the phone width (D-381)", () => {
    expect(
      FLOWS.filter(
        ({ hosts, viewports }) =>
          hosts.includes("mobile") && !viewports.includes("mobile"),
      ).map(({ id }) => id),
      'these flows list the "mobile" host but not the "mobile" viewport (390x844): add it in e2e/flows/flows.ts',
    ).toStrictEqual([]);
  });

  it("rule 1: every flow has a test, and every test names a known flow", () => {
    expect(
      TESTS.filter(({ flows }) => flows.length === 0).map(({ at }) => at),
      'these tests carry no `@flow:<id>` tag: add `{ tag: "@flow:<id>" }` with a flow of e2e/flows/flows.ts',
    ).toStrictEqual([]);
    expect(
      TESTS.flatMap(({ at, flows }) =>
        flows
          .filter((id) => !FLOW_IDS.has(id))
          .map((id) => `${at} @flow:${id}`),
      ),
      "these tags name no flow of e2e/flows/flows.ts",
    ).toStrictEqual([]);
    expect(
      FLOWS.filter(
        ({ id }) => !taggedFlows.has(id) && !Object.hasOwn(UNCOVERED, id),
      ).map(({ id }) => id),
      "no test carries these flows: tag a test with `@flow:<id>`, or add the flow to UNCOVERED in e2e/flows/flows.ts with the reason",
    ).toStrictEqual([]);
  });

  it("rule 2: every Route kind is in a flow", () => {
    const kinds = routeKinds();
    expect(kinds.length).toBeGreaterThan(0);
    const named = new Set(FLOWS.flatMap(({ routeKinds: list }) => list));
    expect(
      kinds.filter((kind) => !named.has(kind as never)),
      "these Route kinds (src/preview-shell/frame/routes/address/address.ts) are in no flow: add them to a flow in e2e/flows/flows.ts",
    ).toStrictEqual([]);
  });

  it("rule 3: every live operation is in a flow, and every flow operation is live", () => {
    const named = new Set(FLOWS.flatMap(({ operations }) => operations));
    expect(
      LIVE.filter((method) => !named.has(method)),
      "these live operations (src/surface/placements.generated.json) are in no flow: add them to a flow in e2e/flows/flows.ts",
    ).toStrictEqual([]);
    expect(
      [...named].filter((method) => !LIVE.includes(method)),
      "these flow operations are not live in src/surface/placements.generated.json: remove them from e2e/flows/flows.ts",
    ).toStrictEqual([]);
  });

  it("rule 4: a flow whose tests are all fixme or skipped is UNCOVERED", () => {
    expect(
      FLOWS.filter(
        ({ id }) =>
          taggedFlows.has(id) &&
          !runnableFlows.has(id) &&
          !Object.hasOwn(UNCOVERED, id),
      ).map(({ id }) => id),
      "these flows' only tests are test.fixme or skipped: make one run, or add the flow to UNCOVERED in e2e/flows/flows.ts with the reason",
    ).toStrictEqual([]);
  });

  it("UNCOVERED only names flows with no runnable test, and only shrinks", () => {
    const entries = Object.keys(UNCOVERED);
    expect(
      entries.filter((id) => !FLOW_IDS.has(id)),
      "these UNCOVERED entries name no flow of e2e/flows/flows.ts",
    ).toStrictEqual([]);
    expect(
      entries.filter((id) => runnableFlows.has(id)),
      "these flows have a runnable test now: remove them from UNCOVERED in e2e/flows/flows.ts and lower BASELINE_SIZE in e2e/flows/flows.test.ts",
    ).toStrictEqual([]);
    expect(
      entries.length,
      entries.length > BASELINE_SIZE
        ? `UNCOVERED grew from ${String(BASELINE_SIZE)} to ${String(entries.length)}: it may not grow. Write the flow's test instead.`
        : `UNCOVERED shrank to ${String(entries.length)}: set BASELINE_SIZE in e2e/flows/flows.test.ts to ${String(entries.length)}.`,
    ).toBe(BASELINE_SIZE);
  });
});

it("keeps the zero-mouse gate free of pointer activation calls", () => {
  const source = readFileSync(
    join(E2E, "shell/html-preview-pages/keyboard-only.spec.ts"),
    "utf8",
  );
  expect(source).not.toMatch(/\.\s*(?:click|tap)\s*\(/u);
});

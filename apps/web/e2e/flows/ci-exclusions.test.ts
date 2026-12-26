import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The tests CI leaves out (`playwright.ci-exclusions.json`, read by
 * `playwright.config.ts` under CI). Each names a spec file, a test that
 * still exists there, a cause and an owner, so a fixed or removed test
 * comes off the list; the baselines check keeps it from growing
 * (development.mdx#baselines-never-grow).
 */
type Entry = {
  readonly cause: unknown;
  readonly owner: unknown;
  readonly projects: unknown;
  readonly why: unknown;
};
type Exclusions = Readonly<Record<string, Readonly<Record<string, Entry>>>>;

const E2E = join(import.meta.dirname, "..");
const EXCLUSIONS = JSON.parse(
  readFileSync(join(E2E, "../config/playwright.ci-exclusions.json"), "utf8"),
) as Exclusions;
const CAUSES = new Set(["product", "seeded-order", "test-drift"]);
/** The projects the web E2E job runs (`.github/workflows/ci.yml`). */
const CI_PROJECTS = ["desktop", "mobile"];
const DESCRIBE = /^test\.describe(?:\.(?:fixme|only|parallel|serial|skip))?$/u;
const TEST = /^test(?:\.(?:fail|fixme|only|skip|slow))?$/u;

const escaped = (text: string) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

/** A template title as a pattern: its substitutions match any text. */
const templatePattern = (node: ts.TemplateExpression) =>
  [
    escaped(node.head.text),
    ...node.templateSpans.map(({ literal }) => `.+${escaped(literal.text)}`),
  ].join("");

/** A declaration's title as a pattern; none when its first argument is no title. */
const titlePatterns = (node?: ts.Node): readonly string[] => {
  if (node !== undefined && ts.isStringLiteralLike(node))
    return [escaped(node.text)];
  return node !== undefined && ts.isTemplateExpression(node)
    ? [templatePattern(node)]
    : [];
};

/** The title path of every test of a spec, as patterns joined by " › ". */
const titlesOf = (file: string): readonly RegExp[] => {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: string[] = [];
  const visit = (node: ts.Node, path: readonly string[]) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      const [title] = titlePatterns(node.arguments[0]);
      if (title !== undefined && DESCRIBE.test(callee)) {
        node.arguments.slice(1).forEach((argument) => {
          visit(argument, [...path, title]);
        });
        return;
      }
      if (title !== undefined && TEST.test(callee)) {
        found.push([...path, title].join(" › "));
        return;
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child, path);
    });
  };
  visit(source, []);
  return found.map((path) => new RegExp(`^${path}$`, "u"));
};

const ENTRIES = Object.entries(EXCLUSIONS).flatMap(([file, tests]) =>
  Object.entries(tests).map(([title, entry]) => ({ entry, file, title })),
);

describe("the tests CI leaves out (playwright.ci-exclusions.json)", () => {
  it("each names its cause and owner", () => {
    expect(ENTRIES.length).toBeGreaterThan(0);
    expect(
      ENTRIES.filter(
        ({ entry }) =>
          !CAUSES.has(String(entry.cause)) ||
          typeof entry.owner !== "string" ||
          entry.owner === "" ||
          typeof entry.why !== "string" ||
          entry.why === "",
      ).map(({ file, title }) => `${file} › ${title}`),
      "an entry needs a cause (product, seeded-order or test-drift), an owner and why",
    ).toStrictEqual([]);
  });

  it("each names the CI projects its test fails in, and no other", () => {
    expect(
      ENTRIES.filter(({ entry: { projects } }) => {
        const named = Array.isArray(projects) ? projects.map(String) : [];
        return (
          named.length === 0 ||
          named.join(",") !==
            CI_PROJECTS.filter((project) => named.includes(project)).join(",")
        );
      }).map(({ file, title }) => `${file} › ${title}`),
      "projects lists desktop, mobile or both, in that order, where the test fails",
    ).toStrictEqual([]);
  });

  it("each names a test its spec still has; take a fixed or removed test off", () => {
    const stale = ENTRIES.filter(({ file, title }) => {
      const path = join(E2E, file);
      return (
        !existsSync(path) ||
        !titlesOf(path).some((pattern) => pattern.test(title))
      );
    }).map(({ file, title }) => `${file} › ${title}`);
    expect(stale).toStrictEqual([]);
  });
});

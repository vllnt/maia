import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  claimsOf,
  PROTOCOL_SLOTS,
  SHELL_SLOT_PLACEMENTS,
  slotProblemsOf,
} from "../../slots";

import { SHELL_SLOT_REGISTRY } from "./slot-registry";

const SOURCE = resolve(import.meta.dirname, "../..");

/** The app's own sources, tests and test helpers left out. */
const sourceFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return entry.name === "testing" ? [] : sourceFiles(path);
    return entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")
      ? [path]
      : [];
  });

/** The `id` a `<ShellSlot>` names; a computed one reads as `<computed>`, which no protocol slot is. */
const idOf = (attributes: ts.JsxAttributes): string => {
  const id = attributes.properties.find(
    (property): property is ts.JsxAttribute =>
      ts.isJsxAttribute(property) && property.name.getText() === "id",
  );
  return id?.initializer !== undefined && ts.isStringLiteral(id.initializer)
    ? id.initializer.text
    : "<computed>";
};

/** The slot ids one file renders through `<ShellSlot id="…">`, as the TypeScript parser reads it. */
const renderedIn = (file: string): readonly string[] => {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const ids: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
      node.tagName.getText() === "ShellSlot"
    )
      ids.push(idOf(node.attributes));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return ids;
};

const rendered = sourceFiles(SOURCE).flatMap(renderedIn);

describe("the shell's slots", () => {
  it("place, render and fill only the protocol's slots, one feature to a single slot", () => {
    expect(
      slotProblemsOf({
        claims: claimsOf(SHELL_SLOT_REGISTRY),
        placements: SHELL_SLOT_PLACEMENTS,
        protocol: PROTOCOL_SLOTS,
        rendered,
      }),
    ).toEqual([]);
  });

  it("render each single-occupancy slot in one place", () => {
    const single = new Set(
      Object.entries(SHELL_SLOT_PLACEMENTS)
        .filter(([, occupancy]) => occupancy === "single")
        .map(([slot]) => slot),
    );
    expect(rendered.filter((id) => single.has(id)).toSorted()).toEqual(
      Object.keys(SHELL_SLOT_REGISTRY)
        .filter((slot) => single.has(slot))
        .toSorted(),
    );
  });
});

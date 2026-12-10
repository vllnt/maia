import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaRegisteredFeatureOperation,
} from "@maiaos/protocol/feature-registry";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { SURFACE_DESKTOP_ONLY } from "../surface";

const SOURCE = resolve(import.meta.dirname, "..");

/** The app's own sources: tests and their helpers send nothing to a Node. */
const sourceFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return entry.name === "testing" ? [] : sourceFiles(path);
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });

/** One request the app sends through `client.<operation>(…)`; `call` names its method as the first argument. */
type Call = {
  readonly file: string;
  readonly method?: string;
  readonly operation: string;
};

/** Every `client.<operation>(…)` in one file, as the TypeScript parser reads it. */
const callsIn = (file: string): readonly Call[] => {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const calls: Call[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "client"
    ) {
      const operation = node.expression.name.text;
      const [first] = node.arguments;
      calls.push({
        file: relative(SOURCE, file),
        operation,
        ...(operation === "call" &&
        first !== undefined &&
        ts.isStringLiteral(first)
          ? { method: first.text }
          : {}),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
};

/** The registry entries a call reaches: by method for `call`, else by its local-node SDK operation. */
const entriesOf = (call: Call): readonly MaiaRegisteredFeatureOperation[] =>
  MAIA_FEATURE_OPERATIONS.filter(({ method, sdk }) =>
    call.operation === "call"
      ? method === call.method
      : sdk !== false &&
        sdk.client === "local-node" &&
        sdk.operation === call.operation,
  );

/**
 * Methods the page may name although the paired surface cannot call them
 * yet. Each one must sit behind a check that skips the request, and say why.
 * Empty: remove a call before you add an entry here.
 */
const SKIPPED_UNTIL_PAIRED: ReadonlySet<string> = new Set<string>();

const DESKTOP_ONLY = new Map<string, string>(
  Object.entries(SURFACE_DESKTOP_ONLY),
);

/**
 * Live web operations the Desktop bridge intentionally holds back today
 * (`apps/desktop/src-tauri/src/node_methods.rs`): task claim tokens (D-383),
 * Node updater confirmations that can target a remote machine (D-387), pause
 * confirmations until the native sheet binds `validUntil` and shows stop
 * scope, skill sync confirmations whose base64 payload exceeds the native
 * sheet, queued turn edits until the native sheet shows full escaped text
 * up to the 16 KiB limit, and task updates (text, priority, Accept) until
 * the registry projects `board.task.update` to Desktop and its bridge lists
 * it; until then a shell's page says so (`HostPage.taskUpdates`) and shows
 * those controls disabled.
 */
const DESKTOP_HELD: ReadonlySet<string> = new Set([
  "board.task.claim",
  "board.task.release",
  "board.task.update",
  "node.update.apply.confirm",
  "node.update.rollback.confirm",
  "session.pause.confirm",
  "skills.sync.confirm",
  "turn.queue.edit",
]);

const MAP = JSON.parse(
  readFileSync(resolve(SOURCE, "surface/placements.generated.json"), "utf8"),
) as { readonly live: Readonly<Record<string, readonly string[]>> };

/** Whether `SURFACE_DESKTOP_ONLY` lets the call send the method from its file. */
const desktopOnlyIn = (
  call: Call,
  { method, projections }: MaiaRegisteredFeatureOperation,
) => projections.desktop !== false && DESKTOP_ONLY.get(method) === call.file;

/** Why one call breaks the contract, or nothing when the browser may send it. */
const problemOf = (call: Call): string | undefined => {
  const entries = entriesOf(call);
  if (entries.length === 0)
    return `${call.file}: client.${call.operation}${call.method === undefined ? "" : `("${call.method}")`} has no entry in the protocol registry. Call a registered local-node operation, or pass \`call\` a string literal method.`;
  const unpaired = entries.filter(
    (entry) =>
      !entry.projections.paired &&
      !SKIPPED_UNTIL_PAIRED.has(entry.method) &&
      !desktopOnlyIn(call, entry),
  );
  if (unpaired.length === 0) return undefined;
  return `${call.file}: ${unpaired.map(({ method }) => method).join(", ")} (client.${call.operation}) is not projected to the paired surface (projections.paired: false), so the Node refuses it from a browser session with 403. Remove the call, or ask the runtime to mark the operation paired in packages/protocol first.`;
};

describe("the web app's Node requests", () => {
  const calls = sourceFiles(SOURCE).flatMap(callsIn);

  it("finds the app's requests", () => {
    expect(calls.length).toBeGreaterThan(20);
  });

  it("send only operations the paired surface may call", () => {
    expect(calls.flatMap((call) => problemOf(call) ?? [])).toStrictEqual([]);
  });

  it("sends a Desktop-only operation only while the Desktop alone projects it", () => {
    const entries = MAIA_FEATURE_OPERATIONS.filter(({ method }) =>
      DESKTOP_ONLY.has(method),
    );
    expect(entries.map(({ method }) => method).toSorted()).toStrictEqual(
      [...DESKTOP_ONLY.keys()].toSorted(),
    );
    expect(
      entries.filter(
        ({ projections }) =>
          projections.paired || projections.desktop === false,
      ),
    ).toStrictEqual([]);
  });

  it("allows a skipped operation only while the registry still refuses it", () => {
    const paired = new Set<string>(
      MAIA_FEATURE_OPERATIONS.filter(
        ({ projections }) => projections.paired,
      ).map(({ method }) => method),
    );
    expect(
      [...SKIPPED_UNTIL_PAIRED].filter((method) => paired.has(method)),
    ).toStrictEqual([]);
  });

  it("projects every live web operation outside DESKTOP_ONLY and DESKTOP_HELD to Desktop", () => {
    const desktop = new Set<string>(
      MAIA_FEATURE_OPERATIONS.filter(
        ({ projections }) => projections.desktop !== false,
      ).map(({ method }) => method),
    );
    const live = Object.keys(MAP.live).toSorted();
    expect(
      live.filter(
        (method) =>
          !DESKTOP_ONLY.has(method) &&
          !DESKTOP_HELD.has(method) &&
          !desktop.has(method),
      ),
    ).toStrictEqual([]);
    expect(
      [...DESKTOP_HELD].filter(
        (method) => !Object.hasOwn(MAP.live, method) || desktop.has(method),
      ),
    ).toStrictEqual([]);
  });
});

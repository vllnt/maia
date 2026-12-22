import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const APP = resolve(import.meta.dirname, "../..");
const FORBIDDEN_PACKAGES = ["@maiaos/sdk", "@maiaos/client-core"];
/**
 * The status tones and the Markdown reader: plain data the web app, the
 * panel and the CLI share, with no client, connection or Effect program
 * behind it.
 */
const ALLOWED_PACKAGES = new Set([
  "@maiaos/client-core/markdown",
  "@maiaos/client-core/status-tone",
]);
const FORBIDDEN_SCOPES = ["connection", "host", "sign-in"].map((scope) =>
  resolve(APP, "src", scope),
);

/**
 * The modules a file imports or re-exports, static or dynamic, as the
 * TypeScript scanner reads them: text inside a string (a sample diff line
 * such as `import { a } from "./a"`) is not an import.
 */
const specifiersOf = (source: string): readonly string[] =>
  ts
    .preProcessFile(source, true, true)
    .importedFiles.map(({ fileName }) => fileName);

const resolveLocal = (from: string, specifier: string) => {
  const base = resolve(dirname(from), specifier);
  const file = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ].find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
  if (file === undefined)
    throw new Error(`Cannot resolve ${specifier} from ${from}`);
  return file;
};

type Imports = {
  readonly locals: readonly string[];
  readonly packages: readonly string[];
};

/**
 * Each file's imports, read and resolved once for every walk in this file:
 * the route walks share most of their modules, so reading them again for
 * each route cost seconds.
 */
const importsByFile = new Map<string, Imports>();

const importsOf = (file: string): Imports => {
  const known = importsByFile.get(file);
  if (known !== undefined) return known;
  const specifiers = specifiersOf(readFileSync(file, "utf8"));
  const imports = {
    locals: specifiers
      .filter((specifier) => specifier.startsWith("."))
      .map((specifier) => resolveLocal(file, specifier)),
    packages: specifiers.filter((specifier) => !specifier.startsWith(".")),
  };
  importsByFile.set(file, imports);
  return imports;
};

/** Every file and package `entry` reaches through static imports. */
const reach = (entry: string) => {
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string): void => {
    if (files.has(file)) return;
    files.add(file);
    const imports = importsOf(file);
    imports.packages.forEach((name) => packages.add(name));
    imports.locals.forEach(visit);
  };
  visit(entry);
  return { files: [...files], packages: [...packages] };
};

describe("the frame and its pages", () => {
  it.each([
    "src/preview-shell/frame-host/index.ts",
    "src/preview-shell/frame-pages/index.ts",
  ])(
    "%s reaches no Node client, connection or sign-in module: the live providers above it bring the connection",
    (entry) => {
      const { files, packages } = reach(resolve(APP, entry));
      expect(files.length).toBeGreaterThan(5);
      expect(
        packages.filter(
          (name) =>
            !ALLOWED_PACKAGES.has(name) &&
            FORBIDDEN_PACKAGES.some(
              (forbidden) =>
                name === forbidden || name.startsWith(`${forbidden}/`),
            ),
        ),
      ).toEqual([]);
      expect(
        files.filter((file) =>
          FORBIDDEN_SCOPES.some((scope) => file.startsWith(`${scope}/`)),
        ),
      ).toEqual([]);
    },
  );
});

/** The route files Next renders: every page, layout and route state under `app/`. */
const ROUTE_FILE = /^(?:error|layout|loading|not-found|page)\.tsx$/u;

const routeFilesIn = (folder: string): readonly string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return routeFilesIn(path);
    return ROUTE_FILE.test(entry.name) ? [path] : [];
  });

/** A page's URL path: its folders under `app/`, with route groups such as `(node)` left out. */
const urlPathOf = (page: string) =>
  dirname(page.slice(resolve(APP, "app").length))
    .split("/")
    .filter((segment) => !/^\([^.].*\)$/u.test(segment))
    .join("/") || "/";

/** A module that holds sample data: a `testing/` fixture, or a mock or sample file. */
const isFixture = (file: string) =>
  file.split("/").includes("testing") ||
  /(?:^|[-.])(?:fixtures?|mock|sample)(?:[-.]|$)/u.test(basename(file));

describe("every route file", () => {
  const routes = routeFilesIn(resolve(APP, "app"));

  it("is found", () => {
    expect(routes.length).toBeGreaterThan(8);
  });

  it("gives each URL path one page, since Next refuses two pages on one path", () => {
    const paths = routes
      .filter((route) => basename(route) === "page.tsx")
      .map(urlPathOf);
    expect(
      paths.filter((path, index) => paths.indexOf(path) !== index),
    ).toEqual([]);
  });

  it("reaches no fixture, mock or sample module: the app shows the Node's data alone", () => {
    expect(
      routes.flatMap((route) =>
        reach(route)
          .files.filter(isFixture)
          .map(
            (file) =>
              `${route.slice(APP.length + 1)} -> ${file.slice(APP.length + 1)}`,
          ),
      ),
    ).toEqual([]);
  });

  it("tells a fixture from a module of the app", () => {
    expect(
      isFixture(
        resolve(APP, "src/preview-shell/testing/workspace/workspace.ts"),
      ),
    ).toBe(true);
    expect(isFixture(resolve(APP, "src/x/mock.ts"))).toBe(true);
    expect(isFixture(resolve(APP, "src/x/sample.ts"))).toBe(true);
    expect(isFixture(resolve(APP, "src/x/sample-data.ts"))).toBe(true);
    expect(isFixture(resolve(APP, "src/x/samples-view.ts"))).toBe(false);
    expect(isFixture(resolve(APP, "src/preview-shell/data.ts"))).toBe(false);
  });
});

/** The app's own sources: tests and `testing/` fixtures may show anything. */
const appSourcesIn = (folder: string): readonly string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory())
      return entry.name === "testing" ? [] : appSourcesIn(path);
    return /\.tsx?$/u.test(entry.name) &&
      !/\.(?:test|d)\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });

/**
 * Text that shows a success the Node did not return, each with the fix. The
 * views (`src/preview-shell`) cannot reach the Node, so a store there that
 * replays the person's edits over the Node's list fakes a change.
 */
const FAKE_SUCCESS: readonly {
  readonly fix: string;
  readonly pattern: RegExp;
  readonly scope: string;
}[] = [
  {
    fix: 'a "(sample)" mark presents made-up data as an answer. Show the Node\'s answer, or the CLI line (`CliOnly`) when the browser cannot call the operation.',
    pattern: /\(sample\)/u,
    scope: "src",
  },
  {
    fix: "a receipt id made in the browser. Quote `receipt.receiptId` from the Node's confirmation (`useFlow`'s `receipt`).",
    pattern: /\brcpt-/u,
    scope: "src",
  },
  {
    fix: "a view store that replays or fakes a change over the Node's data. Send the change through the slot the live shell fills (`changeSlot`), keep the Node's answer, and read the Node again.",
    pattern: /\breplay|\bfakes?\b/iu,
    scope: "src/preview-shell",
  },
  {
    fix: 'a "Preview only" control pretends to act. Run the operation through the Node (`useFlow`, `changeSlot`) with its preview, confirmation and receipt, or show it read-only with the CLI line (`CliOnly`).',
    pattern: /\bpreview only\b/iu,
    scope: "src",
  },
  {
    fix: "a transcript line the browser writes as the assistant's or the Node's. Show the Node's transcript, and run a command through `onCommand` or open the page that does it.",
    pattern: /kind: "(?:assistant|receipt)",\s*text:/u,
    scope: "src/preview-shell",
  },
  {
    fix: "a board that keeps a change in the browser when the Node's source declines it. Send every change to the source: it runs on the Node, or the Node's reason and the CLI line show (`NOT_ON_NODE`).",
    pattern:
      /if \(!source\.\w+\(|leaves it to the local board|local board takes/u,
    scope: "src",
  },
];

/** Each line of one file that shows a success the Node did not return, with its fix. */
const fakesIn = (file: string, text: string): readonly string[] =>
  FAKE_SUCCESS.filter(({ scope }) => file.startsWith(`${scope}/`)).flatMap(
    ({ fix, pattern }) =>
      text
        .split("\n")
        .flatMap((line, index) =>
          pattern.test(line) ? [`${file}:${String(index + 1)}: ${fix}`] : [],
        ),
  );

describe("success the Node did not return", () => {
  const sources = appSourcesIn(resolve(APP, "src"));

  it("finds the app's sources", () => {
    expect(sources.length).toBeGreaterThan(200);
  });

  it("is never shown: no sample receipt, no browser-made receipt id, no store that replays edits, no preview-only control, no browser-written reply", () => {
    expect(
      sources.flatMap((file) =>
        fakesIn(file.slice(APP.length + 1), readFileSync(file, "utf8")),
      ),
    ).toEqual([]);
  });

  it("catches the fakes it replaced", () => {
    expect(
      [
        ["src/preview-shell/inbox/queue/detail.tsx", "`rcpt-${id} (sample)`"],
        [
          "src/preview-shell/agents/model/store.tsx",
          " * panel. The edits replay over every new read of the Node, so the list never",
        ],
        [
          "src/preview-shell/project-settings/model/model.ts",
          " * no protocol operation yet: the preview fakes it.",
        ],
        [
          "src/preview-shell/conversation/view/connect.tsx",
          '  { kind: "assistant", text: previewReplyOf(name, arguments_) },',
        ],
        [
          "src/preview-shell/conversation/commands/commands.ts",
          "  `Preview only. This would ${VERBS[name]}.`;",
        ],
        [
          "src/preview-shell/settings/passkeys/passkeys.tsx",
          "            `Preview only: nothing was sent.`,",
        ],
        [
          "src/preview-shell/goals/items/store.tsx",
          "      if (!source.change(workspaceId, next)) local.change(next);",
        ],
        [
          "src/preview-shell/goals/items/store.tsx",
          "  /** Runs a change on the Node; `false` leaves it to the local board (a goal the Node does not hold). */",
        ],
      ].map(([file = "", text = ""]) => fakesIn(file, text).length),
    ).toEqual([2, 1, 1, 1, 1, 1, 1, 1]);
    expect(
      fakesIn("src/new-session/commands.ts", "a retry replays the receipt"),
    ).toEqual([]);
  });
});

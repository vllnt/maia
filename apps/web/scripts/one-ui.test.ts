import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * One UI for every client (owner, 27 Nov): `apps/web` is the screen tree that
 * the browser, Desktop and mobile shells all host, over the same SDK and Node
 * contract. A shell may adapt to its host (safe areas, exportable routes) but
 * never grows a screen tree of its own. These checks fail on the two ways that
 * rule breaks: a host-named screen tree here, or a parallel UI in apps/client.
 */
const WEB = join(import.meta.dirname, "..");
const CLIENT_SRC = join(WEB, "..", "client", "src");

const SOURCE = /\.(?:ts|tsx)$/u;
const TEST = /\.test\.(?:ts|tsx)$/u;

const filesUnder = (root: string): readonly string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

const sourcesUnder = (root: string) =>
  filesUnder(root).filter((path) => SOURCE.test(path) && !TEST.test(path));

/** Path segments that name a host. A screen tree under one of them is a second UI. */
const HOST_NAMES = new Set(["android", "desktop", "ios", "mobile", "native"]);

/** Where host adapters live: the seam picks transport, session and capabilities per host. */
const SEAM = ["src/connection/", "src/host/"];

/** Files that may ask which host runs the page, today for keyboard labels. The list may shrink, never grow. */
const HOST_IDENTITY_ALLOWED = new Set([
  "src/preview-shell/frame-host/use-frame.ts",
  "src/preview-shell/frame/browser.ts",
  "src/preview-shell/frame/index.ts",
  "src/preview-shell/settings/sections/shortcuts-list.tsx",
]);

/** apps/client UI files on 27 Nov. It hosts nothing new: this number goes down, never up. */
const CLIENT_UI_BASELINE = 98;

const webPath = (path: string) => relative(WEB, path).split(sep).join("/");

describe("one UI for every client", () => {
  it("has no screen tree named after a host outside the host seam", () => {
    const named = [
      ...sourcesUnder(join(WEB, "app")),
      ...sourcesUnder(join(WEB, "src")),
    ]
      .map(webPath)
      .filter((path) => !SEAM.some((seam) => path.startsWith(seam)))
      .filter((path) =>
        path
          .split("/")
          .some((segment) => HOST_NAMES.has(segment.replace(SOURCE, ""))),
      );
    expect(
      named,
      "A host adapts through src/host or src/connection, never with its own screens",
    ).toEqual([]);
  });

  it("asks which host runs the page where the allow-list says, nowhere else", () => {
    const asking = sourcesUnder(join(WEB, "src"))
      .filter((path) => readFileSync(path, "utf8").includes("isDesktopApp"))
      .map(webPath)
      .filter((path) => !SEAM.some((seam) => path.startsWith(seam)));
    const unexpected = asking.filter(
      (path) => !HOST_IDENTITY_ALLOWED.has(path),
    );
    expect(
      unexpected,
      "Read a capability from the host seam instead of branching on the host",
    ).toEqual([]);
    const stale = [...HOST_IDENTITY_ALLOWED].filter(
      (path) => !asking.includes(path),
    );
    expect(
      stale,
      "Remove these from HOST_IDENTITY_ALLOWED: they no longer ask",
    ).toEqual([]);
  });

  it("does not grow apps/client as a parallel UI", () => {
    const ui = sourcesUnder(CLIENT_SRC).filter((path) => path.endsWith(".tsx"));
    expect(
      ui.length,
      "apps/client hosts no new screens; build them in apps/web and lower the baseline when it shrinks",
    ).toBeLessThanOrEqual(CLIENT_UI_BASELINE);
  });
});

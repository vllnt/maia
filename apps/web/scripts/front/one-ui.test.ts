import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * One UI for every client (owner, 27 Nov): `apps/web` is the screen tree that
 * the browser, Desktop and mobile shells all host, over the same SDK and Node
 * contract. A shell may adapt to its host (safe areas, exportable routes) but
 * never grows a screen tree of its own. These checks fail on the two ways that
 * rule breaks: a host-named screen tree here, or a UI in apps/client, which is
 * the iOS shell (3 Dec) and holds no UI file.
 */
const WEB = join(import.meta.dirname, "../..");
const CLIENT = join(WEB, "..", "client");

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
  "src/preview-shell/frame-host/use-frame/use-frame.ts",
  "src/preview-shell/frame/browser/browser.ts",
  "src/preview-shell/frame/browser/index.ts",
  "src/preview-shell/frame/index.ts",
  "src/preview-shell/settings/sections/providers/shortcuts-list.tsx",
]);

/** Folders of apps/client that hold no source of the shell: installs and generated native projects. */
const CLIENT_GENERATED = new Set([".expo", "android", "ios", "node_modules"]);

/** A file that draws UI: a component, a style sheet or a page. */
const UI_FILE = /\.(?:css|html|jsx|scss|tsx)$/u;

/** The shell's files that could draw UI, outside its installs and generated projects. */
const clientUiFiles = () =>
  readdirSync(CLIENT, { withFileTypes: true })
    .filter((entry) => !CLIENT_GENERATED.has(entry.name))
    .flatMap((entry) =>
      entry.isDirectory()
        ? filesUnder(join(CLIENT, entry.name))
        : [join(CLIENT, entry.name)],
    )
    .filter((path) => UI_FILE.test(path))
    .map((path) => relative(CLIENT, path).split(sep).join("/"));

const read = (path: string) => readFileSync(join(WEB, path), "utf8");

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

  it("keeps apps/client a shell: no UI file and no screen tree", () => {
    expect(
      clientUiFiles(),
      "apps/client is the iOS shell; build every screen in apps/web",
    ).toEqual([]);
    expect(
      existsSync(join(CLIENT, "src")),
      "apps/client has no src/ tree: index.ts mounts the native view alone",
    ).toBe(false);
  });

  it("runs to a phone's edges and keeps the frame below its status bar", () => {
    expect(read("app/layout.tsx")).toMatch(/viewportFit: "cover"/u);
    // The inset is 0 in a desktop window and a browser tab, so nothing moves there.
    const [root = ""] =
      /className="flex h-dvh flex-col[^"]*"/u.exec(
        read("src/preview-shell/frame-host/regions/preview-frame.tsx"),
      ) ?? [];
    expect(root).toContain("pt-[env(safe-area-inset-top)]");
    // A drawer portals out of the frame root, so it pads itself.
    expect(read("src/preview-shell/frame/routes/drawer.tsx")).toContain(
      "pt-[env(safe-area-inset-top)]",
    );
  });
});

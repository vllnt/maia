import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { ConfigProvider, Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  installedPanelDirectory,
  makePanelAssets,
  PANEL_CONTENT_SECURITY_POLICY,
  panelAssetHeaders,
  panelAssetPath,
  resolvePanelDirectory,
} from "./assets.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "maia-panel-assets-"));
  mkdirSync(join(root, "build", "assets"), { recursive: true });
  writeFileSync(join(root, "build", "index.html"), "<!doctype html>");
  writeFileSync(join(root, "build", "assets", "main-abc123.js"), "export {};");
  writeFileSync(join(root, "secret.txt"), "outside");
  symlinkSync(join(root, "secret.txt"), join(root, "build", "leak.txt"));
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

const read = (directory: string | undefined, path: string) =>
  Effect.runPromise(
    makePanelAssets(directory).pipe(
      Effect.flatMap((assets) => assets.read(path)),
      Effect.provide([NodeFileSystem.layer, NodePath.layer]),
    ),
  );

const resolveFrom = (
  moduleUrl: string,
  environment: Record<string, string> = {},
) =>
  Effect.runPromise(
    resolvePanelDirectory(moduleUrl).pipe(
      Effect.provide([
        NodeFileSystem.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: environment })),
      ]),
    ),
  );

const executable = (name: string) =>
  pathToFileURL(join(root, name, "maia-node-main.mjs")).href;

describe("panel build resolution", () => {
  // The build a workspace Node resolves through its `@maiaos/panel` link.
  const packageBuild = fileURLToPath(
    new URL("../../../../../../apps/panel/dist", import.meta.url),
  );

  it("serves the panel/ folder beside the executable when it holds a page", async () => {
    mkdirSync(join(root, "bin", "panel"), { recursive: true });
    writeFileSync(join(root, "bin", "panel", "index.html"), "<!doctype html>");
    expect(await resolveFrom(executable("bin"))).toBe(
      join(root, "bin", "panel"),
    );
  });

  it("falls back to the package build when no panel/ folder sits beside the executable", async () => {
    mkdirSync(join(root, "bin"));
    expect(await resolveFrom(executable("bin"))).toBe(packageBuild);
  });

  it("ignores a panel/ folder without a page", async () => {
    mkdirSync(join(root, "bin", "panel"), { recursive: true });
    writeFileSync(join(root, "bin", "panel", "main.js"), "export {};");
    expect(await resolveFrom(executable("bin"))).toBe(packageBuild);
  });

  it("falls back, and does not fail, when the module is not a file", async () => {
    expect(await resolveFrom("data:text/javascript,export{}")).toBe(
      packageBuild,
    );
  });

  it("serves a test-mode override before the panel/ folder beside the executable", async () => {
    mkdirSync(join(root, "bin", "panel"), { recursive: true });
    writeFileSync(join(root, "bin", "panel", "index.html"), "<!doctype html>");
    const environment = {
      ["MAIA_NODE_TEST_PANEL_DIRECTORY"]: join(root, "build"),
      ["MAIA_TEST_MODE"]: "1",
    };
    expect(await resolveFrom(executable("bin"), environment)).toBe(
      join(root, "build"),
    );
    expect(
      await resolveFrom(executable("bin"), {
        ["MAIA_NODE_TEST_PANEL_DIRECTORY"]: join(root, "build"),
      }),
    ).toBe(join(root, "bin", "panel"));
  });
});

describe("panel asset paths", () => {
  it("maps /panel/ to index.html and keeps a file path", () => {
    expect(panelAssetPath("/panel/")).toBe("index.html");
    expect(panelAssetPath("/panel/?x=1")).toBe("index.html");
    expect(panelAssetPath("/panel/assets/main-abc123.js")).toBe(
      "assets/main-abc123.js",
    );
  });

  it.each([
    "/panel/../secret.txt",
    "/panel/assets/../../secret.txt",
    "/panel/%2e%2e/secret.txt",
    "/panel/..%2fsecret.txt",
    "/panel/assets//main.js",
    "/panel/assets/%5c..%5csecret.txt",
    "/panel/%00",
    "/panel/%E0%A4%A",
    "/panelx/index.html",
  ])("refuses %s, a path outside the build or malformed", (url) => {
    expect(panelAssetPath(url)).toBeUndefined();
  });
});

describe("panel asset headers", () => {
  it("never stores index.html and keeps a hashed file immutable", () => {
    const page = new Map(panelAssetHeaders("index.html", 10));
    expect(page.get("cache-control")).toBe("no-store");
    expect(page.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.get("content-security-policy")).toBe(
      PANEL_CONTENT_SECURITY_POLICY,
    );
    expect(page.get("x-content-type-options")).toBe("nosniff");
    expect(page.get("referrer-policy")).toBe("no-referrer");
    const hashed = new Map(panelAssetHeaders("assets/main-abc123.js", 10));
    expect(hashed.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(hashed.get("content-type")).toBe("text/javascript; charset=utf-8");
  });
});

describe("panel asset reads", () => {
  it("reads a file inside the build", async () => {
    const found = await read(join(root, "build"), "assets/main-abc123.js");
    expect(found.kind).toBe("asset");
    expect(
      found.kind === "asset" ? Buffer.from(found.body).toString() : "",
    ).toBe("export {};");
  });

  it("answers missing without a build and not_found for an absent file", async () => {
    expect(await read(undefined, "index.html")).toEqual({ kind: "missing" });
    expect(await read(join(root, "absent"), "index.html")).toEqual({
      kind: "missing",
    });
    expect(await read(join(root, "build"), "absent.js")).toEqual({
      kind: "not_found",
    });
  });

  it("refuses a symbolic link that leaves the build, and a folder", async () => {
    expect(await read(join(root, "build"), "leak.txt")).toEqual({
      kind: "not_found",
    });
    expect(await read(join(root, "build"), "assets")).toEqual({
      kind: "not_found",
    });
  });
});

const directoryWith = (environment: Record<string, string>) =>
  Effect.runPromise(
    installedPanelDirectory.pipe(
      Effect.provide([
        NodeFileSystem.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: environment })),
      ]),
    ),
  );

describe("the installed panel directory", () => {
  it("serves a test's build in test mode alone", async () => {
    const build = join(root, "build");
    expect(
      await directoryWith({
        ["MAIA_NODE_TEST_PANEL_DIRECTORY"]: build,
        ["MAIA_TEST_MODE"]: "1",
      }),
    ).toBe(build);
    expect(
      await directoryWith({ ["MAIA_NODE_TEST_PANEL_DIRECTORY"]: build }),
    ).not.toBe(build);
  });
});

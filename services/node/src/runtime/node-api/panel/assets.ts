import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { NODE_API_PANEL_PATH } from "@maiaos/protocol";
import { Config, Effect, FileSystem, Option, Path } from "effect";

/** The policy of every panel page and file (#389): its own origin alone, no inline script, no framing. */
export const PANEL_CONTENT_SECURITY_POLICY =
  "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

// The build's content-hashed files sit in `assets/`; any other file can change
// under the same name, so no cache keeps it.
const HASHED_PREFIX = "assets/";
const IMMUTABLE = "public, max-age=31536000, immutable";
const MAX_ASSET_BYTES = 16 * 1024 * 1024;

const CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
  ["css", "text/css; charset=utf-8"],
  ["html", "text/html; charset=utf-8"],
  ["ico", "image/x-icon"],
  ["js", "text/javascript; charset=utf-8"],
  ["json", "application/json"],
  ["map", "application/json"],
  ["png", "image/png"],
  ["svg", "image/svg+xml"],
  ["txt", "text/plain; charset=utf-8"],
  ["webp", "image/webp"],
  ["woff2", "font/woff2"],
]);

/** What a panel path finds: a file of the build, no build at all, or no such file. */
export type PanelAssetLookup =
  | { readonly body: Uint8Array; readonly kind: "asset" }
  | { readonly kind: "missing" }
  | { readonly kind: "not_found" };

/** Reads a file of the panel build by its path relative to the build directory. */
export type NodeApiPanelAssets = {
  readonly read: (path: string) => Effect.Effect<PanelAssetLookup>;
};

const MISSING: PanelAssetLookup = { kind: "missing" };
const NOT_FOUND: PanelAssetLookup = { kind: "not_found" };

const decodedPath = (encoded: string): string | undefined => {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
};

const safeSegment = (segment: string): boolean =>
  segment !== "" &&
  segment !== "." &&
  segment !== ".." &&
  !/[\\:\0]/u.test(segment);

/**
 * The file a `GET /panel/…` names, relative to the build: `index.html` for
 * `/panel/`. A path with an empty, `.` or `..` segment, a backslash, a colon
 * or a NUL, encoded or not, is outside the build and names none.
 */
export const panelAssetPath = (url: string): string | undefined => {
  if (!url.startsWith(NODE_API_PANEL_PATH)) return undefined;
  const [encoded = ""] = url.slice(NODE_API_PANEL_PATH.length).split("?", 1);
  if (encoded === "") return "index.html";
  const decoded = decodedPath(encoded);
  return decoded?.split("/").every(safeSegment) === true ? decoded : undefined;
};

const contentType = (path: string): string =>
  CONTENT_TYPES.get(path.slice(path.lastIndexOf(".") + 1)) ??
  "application/octet-stream";

/** The headers of every panel response: the content policy, no sniffing, no referrer, no caching. */
export const panelResponseHeaders = (
  type: string,
  length: number,
): readonly (readonly [string, string])[] => [
  ["cache-control", "no-store"],
  ["content-length", String(length)],
  ["content-security-policy", PANEL_CONTENT_SECURITY_POLICY],
  ["content-type", type],
  ["cross-origin-resource-policy", "same-origin"],
  ["referrer-policy", "no-referrer"],
  ["x-content-type-options", "nosniff"],
];

/** A file's headers: a hashed file is immutable, `index.html` and any other file are never stored. */
export const panelAssetHeaders = (path: string, length: number) =>
  panelResponseHeaders(contentType(path), length).map(([name, value]) =>
    name === "cache-control" && path.startsWith(HASHED_PREFIX)
      ? ([name, IMMUTABLE] as const)
      : ([name, value] as const),
  );

/**
 * A test-mode Node's panel build, when its test names one. A release build
 * (`MAIA_RELEASE_BUILD`) compiles the hook out, like the Node's other test
 * hooks, so no environment can point a released Node at another directory.
 */
const testPanelDirectory =
  typeof MAIA_RELEASE_BUILD === "undefined"
    ? Effect.gen(function* () {
        const mode = yield* Config.option(Config.String("MAIA_TEST_MODE"));
        const directory = yield* Config.option(
          Config.String("MAIA_NODE_TEST_PANEL_DIRECTORY"),
        );
        return Option.getOrUndefined(mode) === "1"
          ? Option.filter(directory, (path) => path !== "")
          : Option.none<string>();
      }).pipe(Effect.orElseSucceed(() => Option.none<string>()))
    : Effect.succeed(Option.none<string>());

/**
 * The `panel/` folder beside the executable at `moduleUrl`, when it holds a
 * page: the Node's build copies the panel there
 * (`services/node/scripts/bundle/bundle-panel.mjs`), because `@maiaos/panel` is
 * private and never installed with the Node.
 */
const bundledPanelDirectory = (moduleUrl: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = yield* Effect.try(() =>
      join(dirname(fileURLToPath(moduleUrl)), "panel"),
    );
    return (yield* fileSystem.exists(join(directory, "index.html")))
      ? directory
      : undefined;
  }).pipe(Effect.option, Effect.map(Option.getOrUndefined));

/**
 * The build of the `@maiaos/panel` package this Node resolves, or none when
 * the package is not installed beside it. This ambient lookup follows whatever
 * package the module graph links, so a release build compiles it out, like the
 * test hooks: a released Node serves the copy its own build placed, or none.
 */
const packagePanelDirectory =
  typeof MAIA_RELEASE_BUILD === "undefined"
    ? Effect.try(() =>
        join(
          dirname(
            fileURLToPath(import.meta.resolve("@maiaos/panel/package.json")),
          ),
          "dist",
        ),
      ).pipe(Effect.option)
    : Effect.succeed(Option.none<string>());

/**
 * The panel build the Node running from `moduleUrl` serves, first match wins:
 * a test-mode Node's `MAIA_NODE_TEST_PANEL_DIRECTORY` (the panel's served
 * end-to-end test points the built Node at the panel's own build), the
 * `panel/` folder beside the executable, then the build of the
 * `@maiaos/panel` package a workspace Node links. Unit tests pass a fixture
 * directory to `makePanelAssets` instead.
 */
export const resolvePanelDirectory = (moduleUrl: string) =>
  Effect.gen(function* () {
    const test = yield* testPanelDirectory;
    if (Option.isSome(test)) return test.value;
    const bundled = yield* bundledPanelDirectory(moduleUrl);
    if (bundled !== undefined) return bundled;
    return Option.getOrUndefined(yield* packagePanelDirectory);
  });

/**
 * The panel build this Node serves. An installed Node is the bundle in
 * `dist/bin`, so its copy sits at `dist/bin/panel/`; a Node that `maia-node
 * remote install` installed finds it in `panel/` of its release folder; a
 * workspace Node finds the package build.
 */
export const installedPanelDirectory = resolvePanelDirectory(import.meta.url);

/**
 * Reads the panel build in `directory`, or answers `missing` when there is
 * none. A file must resolve, symbolic links followed, to a regular file inside
 * the build, at most 16 MiB.
 */
export const makePanelAssets = Effect.fn("NodeApiPanel.makeAssets")(function* (
  directory: string | undefined,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const readInside = (root: string, relative: string) =>
    Effect.gen(function* () {
      const real = yield* fileSystem.realPath(path.join(root, relative));
      const inside = path.relative(root, real);
      if (inside === "" || inside.startsWith("..") || path.isAbsolute(inside))
        return NOT_FOUND;
      const info = yield* fileSystem.stat(real);
      if (info.type !== "File" || Number(info.size) > MAX_ASSET_BYTES)
        return NOT_FOUND;
      const body = yield* fileSystem.readFile(real);
      return { body, kind: "asset" } satisfies PanelAssetLookup;
    }).pipe(Effect.orElseSucceed(() => NOT_FOUND));
  return {
    read: (relative) =>
      directory === undefined
        ? Effect.succeed(MISSING)
        : fileSystem.realPath(directory).pipe(
            Effect.matchEffect({
              onFailure: () => Effect.succeed(MISSING),
              onSuccess: (root) => readInside(root, relative),
            }),
          ),
  } satisfies NodeApiPanelAssets;
});

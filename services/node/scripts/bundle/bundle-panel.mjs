import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { resolve } from "node:path";

/** The list of bundled source files the panel's build writes (`apps/panel/vite.config.ts` owns the name). */
const MODULE_INPUTS_FILE = "module-inputs.json";

/** @param {unknown} value @returns {value is ReadonlyArray<string>} */
const isPathList = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * The source files the panel build bundled, as absolute paths.
 * @param {string} panelBuild
 * @returns {ReadonlyArray<string>}
 */
const readModuleInputs = (panelBuild) => {
  const path = resolve(panelBuild, MODULE_INPUTS_FILE);
  if (!existsSync(path)) {
    throw new Error(
      `${path} is missing: rebuild the panel (pnpm --filter @maiaos/panel build). Its bundled packages must reach the Node's notices.`,
    );
  }
  /** @type {unknown} */
  const inputs = JSON.parse(readFileSync(path, "utf8"));
  if (!isPathList(inputs)) {
    throw new TypeError(`${path} must list source file paths.`);
  }
  return inputs.map((input) => resolve(panelBuild, input));
};

/**
 * Puts the local panel build beside the Node executable, in `panel/`, where an
 * installed Node serves it from (`resolvePanelDirectory` in
 * `src/runtime/node-api/panel/assets.ts` looks for `panel/index.html` next to
 * the bundle). `@maiaos/panel` is private and never installed, so the Node
 * package carries the build itself, inside the `dist/bin` its `files` list. The
 * release manifest binds each of its files (role `panel`), and a remote install
 * copies them into the release folder.
 *
 * The copy is fresh and holds the page and `assets/` alone: the folder goes
 * first, so a stale copy never outlives a newer build, and a list the build
 * wrote for the notices stays behind. A release build without a panel build
 * fails; any other build ships without one and the Node answers 404 on
 * `/panel/`, which fails closed.
 * @param {Readonly<{ outputDirectory: string; panelBuild: string; releaseBuild: boolean }>} input
 * @returns {ReadonlyArray<string> | undefined} the source files the copied build bundled, for the Node's notices and SBOM, or undefined when the package ships no panel
 */
export const bundlePanel = ({ outputDirectory, panelBuild, releaseBuild }) => {
  const destination = resolve(outputDirectory, "panel");
  rmSync(destination, { force: true, recursive: true });
  if (!existsSync(resolve(panelBuild, "index.html"))) {
    if (releaseBuild) {
      throw new Error(
        `A release build ships the local panel, and ${panelBuild} has no index.html: run pnpm --filter @maiaos/panel build first.`,
      );
    }
    return;
  }
  const inputs = readModuleInputs(panelBuild);
  mkdirSync(destination, { recursive: true });
  copyFileSync(
    resolve(panelBuild, "index.html"),
    resolve(destination, "index.html"),
  );
  cpSync(resolve(panelBuild, "assets"), resolve(destination, "assets"), {
    recursive: true,
  });
  return inputs;
};

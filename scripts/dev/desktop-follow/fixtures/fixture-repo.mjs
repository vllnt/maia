import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../../lib/process.mjs";

/** Where the fake build writes the app, relative to the build worktree. */
export const FAKE_APP = "out/maia-desktop.cjs";

/** The build command that runs the fake build. */
export const FAKE_BUILD_COMMAND = `"${process.execPath}" "${join(
  dirname(fileURLToPath(import.meta.url)),
  "fake-desktop-build.mjs",
)}"`;

/**
 * A workspace the follower can read: Desktop depends on a shared package, and a third package has no link to either.
 * @type {ReadonlyArray<readonly [path: string, content: string]>}
 */
const FILES = [
  ["apps/client/boot-mode.txt", "ok\n"],
  ["apps/client/package.json", '{ "name": "@fixture/client" }\n'],
  ["apps/client/screen.txt", "first screen\n"],
  [
    "apps/desktop/package.json",
    '{ "name": "@fixture/desktop", "dependencies": { "@fixture/shared": "workspace:*" } }\n',
  ],
  ["package.json", '{ "name": "fixture", "private": true }\n'],
  ["packages/shared/package.json", '{ "name": "@fixture/shared" }\n'],
  ["packages/shared/shared.txt", "shared\n"],
  ["packages/unrelated/notes.txt", "notes\n"],
  ["packages/unrelated/package.json", '{ "name": "@fixture/unrelated" }\n'],
  ["pnpm-lock.yaml", "lockfileVersion: '9.0'\n"],
  ["pnpm-workspace.yaml", "packages:\n  - apps/*\n  - packages/*\n"],
];

/**
 * Writes a file, commits it on the checked out branch, and returns the commit.
 * @param {string} root @param {string} path @param {string} content
 */
export const commitFile = (root, path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", `change ${path}`],
    cwd: root,
  });
  return runIsolatedGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: root,
  }).trim();
};

/**
 * A git repository with the fixture workspace on branch `main`.
 * @param {string} root
 * @returns {string} the first commit
 */
export const createFixtureRepository = (root) => {
  mkdirSync(root, { recursive: true });
  initializeFixtureRepository(root);
  runIsolatedGit({
    arguments: ["checkout", "--quiet", "-b", "main"],
    cwd: root,
  });
  FILES.forEach(([path, content]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  });
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "fixture workspace"],
    cwd: root,
  });
  return runIsolatedGit({ arguments: ["rev-parse", "HEAD"], cwd: root }).trim();
};

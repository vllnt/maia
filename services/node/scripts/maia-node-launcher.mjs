#!/usr/bin/env node
// Enables Node's compile cache in the state folder, then loads the bundle, so
// Node reuses the compiled bundle instead of parsing 4 MB of source again.
// MAIA_NODE_COMPILE_CACHE=0, or a folder not private to this user, turns the
// cache off (one line on stderr). Keep all other logic out of this file.
import { lstatSync, mkdirSync, writeSync } from "node:fs";
import { constants, enableCompileCache } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import process from "node:process";
import { URL } from "node:url";

const xdg = process.env.XDG_STATE_HOME ?? "";
const state =
  process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support", "Maia")
    : join(isAbsolute(xdg) ? xdg : join(homedir(), ".local", "state"), "maia");
const directory = join(state, "compile-cache");
const problem = () => {
  try {
    mkdirSync(directory, { mode: 0o700, recursive: true });
    const info = lstatSync(directory);
    const mine = info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
    if (!info.isDirectory() || !mine) return "not a private folder";
    const result = enableCompileCache(directory);
    return result.status === constants.compileCacheStatus.FAILED
      ? result.message
      : undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};
const found =
  process.env.MAIA_NODE_COMPILE_CACHE === "0" || process.platform === "win32"
    ? undefined
    : problem();
if (found !== undefined) {
  try {
    writeSync(2, `maia-node: compile cache off: ${directory}: ${found}\n`);
  } catch {
    // A closed stderr must not stop the Node.
  }
}
await import(new URL("maia-node-main.mjs", import.meta.url).href);

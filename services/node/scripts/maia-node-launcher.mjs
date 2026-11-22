#!/usr/bin/env node
// Enables Node's compile cache in the state folder, then loads the bundle, so
// Node reuses the compiled bundle instead of parsing 4 MB of source again.
// `compile_cache = false` under [node] in config.toml, or a folder not private
// to this user, turns the cache off (one line on stderr). The deprecated
// MAIA_NODE_COMPILE_CACHE=0 does the same while this build honors it. Keep all
// other logic out of this file.
import { lstatSync, mkdirSync, readFileSync, writeSync } from "node:fs";
import { constants, enableCompileCache } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { URL } from "node:url";

const xdg = process.env.XDG_STATE_HOME ?? "";
const state =
  process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support", "Maia")
    : join(isAbsolute(xdg) ? xdg : join(homedir(), ".local", "state"), "maia");
const directory = join(state, "compile-cache");
/** @param {string} text */
const say = (text) => {
  try {
    writeSync(2, `${text}\n`);
  } catch {
    // A closed stderr must not stop the Node.
  }
};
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
/** @param {string | URL} path @returns {string} */
const read = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
// The Node checks the whole file at start; here one line is enough.
const fileTurnsCacheOff = () => {
  const home = resolve(process.env.MAIA_HOME ?? join(homedir(), ".maia"));
  let table = "";
  return read(join(home, "config.toml"))
    .split(/\r?\n/u)
    .some((raw) => {
      const line = raw.trim();
      table = /^\[([A-Za-z0-9_-]+)\]\s*(?:#.*)?$/u.exec(line)?.[1] ?? table;
      return (
        table === "node" && /^compile_cache\s*=\s*false\s*(?:#.*)?$/u.test(line)
      );
    });
};
// Keep equal to the last canary of COMPILE_CACHE_ALIAS, and the line to
// DEPRECATED_VARIABLES_CANARY_LINE, in @maiaos/agent; a test starts this
// launcher on both sides of it.
const LAST_CANARY = 65;
const aliasHonored = () => {
  let version = "";
  try {
    const manifest = /** @type {{ application?: { version?: unknown } }} */ (
      JSON.parse(read(new URL("maia-node.release.json", import.meta.url)))
    );
    version = String(manifest.application?.version);
  } catch {
    // No manifest means no known build, so the variable has no effect.
  }
  const canary = /^0\.1\.0-canary\.([1-9][0-9]*)$/u.exec(version)?.[1];
  return (
    version === "0.0.0" ||
    (canary !== undefined && Number(canary) <= LAST_CANARY)
  );
};
const variable = "MAIA_NODE_COMPILE_CACHE";
const alias =
  process.env[variable] !== undefined && aliasHonored()
    ? process.env[variable]
    : undefined;
if (alias !== undefined) {
  say(
    `${variable} is deprecated and a later canary ignores it. It still wins over node.compile_cache in config.toml for now; set node.compile_cache in config.toml and unset ${variable}.`,
  );
}
const off = alias === undefined ? fileTurnsCacheOff() : alias === "0";
const found = off || process.platform === "win32" ? undefined : problem();
if (found !== undefined) {
  say(`maia-node: compile cache off: ${directory}: ${found}`);
}
await import(new URL("maia-node-main.mjs", import.meta.url).href);

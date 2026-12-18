#!/usr/bin/env node
// Enables Node's compile cache in the state folder, or in `runtime.root` when
// the profile's config.toml sets it, then loads the bundle, so Node reuses the compiled
// bundle instead of parsing 4 MB of source again. `compile_cache = false`
// under [node] in config.toml, or a folder not private to this user, turns
// the cache off (one line on stderr). Keep all other logic out of this file.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { constants, enableCompileCache } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { URL } from "node:url";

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
// The Node checks the whole file at start; here a line each is enough.
const home = resolve(process.env.MAIA_HOME ?? join(homedir(), ".maia"));
// The profile as the Node selects it: the start's or state check's own
// --profile, then MAIA_PROFILE, then default; a command group's --profile,
// such as remote install's, names its target. A named profile reads its own
// file when it has one.
const words = process.argv.slice(2);
const first = words[0] === "--json" ? words[1] : words[0];
const forThisProcess =
  first === undefined || first.startsWith("-") || first === "state";
const flag = forThisProcess ? words.indexOf("--profile") : -1;
const profile =
  (flag === -1 ? undefined : words[flag + 1]) ??
  (process.env.MAIA_PROFILE || "default");
const own = join(home, "profiles", profile, "config.toml");
const file =
  profile !== "default" &&
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(profile) &&
  existsSync(own)
    ? own
    : join(home, "config.toml");
/** The value of each `key = value` line of the file, keyed `table.key`. */
const settings = (() => {
  let table = "";
  /** @type {Map<string, string>} */
  const found = new Map();
  read(file)
    .split(/\r?\n/u)
    .forEach((raw) => {
      const line = raw.trim();
      table = /^\[([A-Za-z0-9_-]+)\]\s*(?:#.*)?$/u.exec(line)?.[1] ?? table;
      const entry = /^([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*(?:#.*)?$/u.exec(line);
      if (entry !== null)
        found.set(`${table}.${entry[1] ?? ""}`, entry[2] ?? "");
    });
  return found;
})();
const fileTurnsCacheOff = () => settings.get("node.compile_cache") === "false";
/** `runtime.root`, when it holds one absolute double-quoted path. */
const runtimeRoot = () => {
  const value = /^"([^"\\]+)"$/u.exec(settings.get("runtime.root") ?? "")?.[1];
  return value !== undefined && isAbsolute(value) ? value : undefined;
};
const xdg = process.env.XDG_STATE_HOME ?? "";
const state =
  process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support", "Maia")
    : join(isAbsolute(xdg) ? xdg : join(homedir(), ".local", "state"), "maia");
const directory = join(runtimeRoot() ?? state, "compile-cache");
const off = fileTurnsCacheOff();
const found = off || process.platform === "win32" ? undefined : problem();
if (found !== undefined) {
  say(`maia-node: compile cache off: ${directory}: ${found}`);
}
await import(new URL("maia-node-main.mjs", import.meta.url).href);

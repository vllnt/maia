import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fchmodSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { withLock } from "./ports.mjs";

/** @typedef {Readonly<{ maiaHome: string; profile: string }>} ProfileHome a Maia home and the profile a dev or lab Node runs as */

const TABLE = /^\s*\[([^\]]*)\]\s*(?:#.*)?$/u;

/**
 * The text of a `config.toml` with `key` under `[node]` set to `value`, a TOML
 * literal: the new line takes the place of the table's line for that key,
 * else goes right under the `[node]` header, else ends the file in a new
 * `[node]` table. Every other line stays unchanged.
 * @param {string} text @param {string} key @param {string} value
 */
export const withNodeSetting = (text, key, value) => {
  const entry = `${key} = ${value}`;
  const line = new RegExp(`^\\s*${key}\\s*=`, "u");
  const lines = text === "" ? [] : text.replace(/\n$/u, "").split("\n");
  const header = lines.findIndex((row) => TABLE.exec(row)?.[1] === "node");
  if (header === -1) {
    return `${[...lines, ...(lines.length === 0 ? [] : [""]), "[node]", entry].join("\n")}\n`;
  }
  const next = lines.findIndex(
    (row, index) => index > header && TABLE.test(row),
  );
  const end = next === -1 ? lines.length : next;
  const existing = lines.findIndex(
    (row, index) => index > header && index < end && line.test(row),
  );
  return `${(existing === -1
    ? lines.toSpliced(header + 1, 0, entry)
    : lines.with(existing, entry)
  ).join("\n")}\n`;
};

/** The text of a `config.toml` with `port_range` under `[node]` set to `range`. @param {string} text @param {string} range */
export const withNodePortRange = (text, range) =>
  withNodeSetting(text, "port_range", `"${range}"`);

/**
 * The `config.toml` a profile's Node reads: the home's own for `default`,
 * else `profiles/<profile>/config.toml`.
 * @param {ProfileHome} target
 */
export const profileConfigPath = ({ maiaHome, profile }) =>
  profile === "default"
    ? join(maiaHome, "config.toml")
    : join(maiaHome, "profiles", profile, "config.toml");

/**
 * Gives a named profile its own `config.toml` when it has none, as a copy of
 * the home's (the settings that profile reads while it has no file), or
 * empty. It writes a draft private to the user beside the file and links it
 * in while the name is still free, so an existing file, valid or not, is
 * never touched. Returns the file's path.
 * @param {ProfileHome} target
 */
export const ensureProfileConfig = (target) => {
  const path = profileConfigPath(target);
  if (target.profile === "default" || existsSync(path)) return path;
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const home = join(target.maiaHome, "config.toml");
  const text = existsSync(home) ? readFileSync(home, "utf8") : "";
  const draft = `${path}.${randomBytes(6).toString("hex")}.draft`;
  // Opened here, so the cleanup below removes this call's draft alone.
  const descriptor = openSync(draft, "wx", 0o600);
  try {
    try {
      writeFileSync(descriptor, text);
    } finally {
      closeSync(descriptor);
    }
    linkSync(draft, path);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
      throw error;
  } finally {
    rmSync(draft, { force: true });
  }
  return path;
};

/**
 * Sets one `[node]` key of the profile's `config.toml` to a TOML literal,
 * creating what is missing (`ensureProfileConfig`); answers whether the file
 * changed, since a Node reads it at start. Under the file's lock it reads the
 * file afresh, so two writers never lose each other's keys, and renames a
 * complete draft over it, so a failed write changes no byte of it. The file
 * keeps its mode; a new one is private to the user.
 * @param {ProfileHome} target @param {string} key @param {string} value
 * @returns {boolean}
 */
export const writeNodeSetting = (target, key, value) => {
  mkdirSync(target.maiaHome, { mode: 0o700, recursive: true });
  const path = ensureProfileConfig(target);
  return withLock(`${path}.lock`, (held) => {
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    const next = withNodeSetting(text, key, value);
    if (next === text) return false;
    // The real file, so a linked config.toml stays a link.
    const file = existsSync(path) ? realpathSync(path) : path;
    const draft = `${file}.${randomBytes(6).toString("hex")}.draft`;
    const descriptor = openSync(draft, "wx", 0o600);
    try {
      try {
        if (existsSync(file))
          fchmodSync(descriptor, statSync(file).mode & 0o7777);
        writeFileSync(descriptor, next);
      } finally {
        closeSync(descriptor);
      }
      if (!held()) return writeNodeSetting(target, key, value);
      renameSync(draft, file);
      return true;
    } finally {
      rmSync(draft, { force: true });
    }
  });
};

/**
 * Sets `port_range` under `[node]` in the profile's `config.toml`, creating
 * the folders and the file when missing, so a dev or lab Node leases
 * Session ports from its own block and no other.
 * @param {ProfileHome} target @param {string} range
 */
export const writeNodePortRange = (target, range) => {
  writeNodeSetting(target, "port_range", `"${range}"`);
};

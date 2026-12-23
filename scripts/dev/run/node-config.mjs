import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  linkSync,
  lstatSync,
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
import { TextDecoder } from "node:util";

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
 * every byte of the home's (the settings that profile reads while it has no
 * file), or empty when the home has none. It refuses a home file it cannot
 * read as a regular file, such as a link to a missing or hidden file or a
 * FIFO, before creating anything. It writes a draft private to the user
 * beside the file and links it in while the name is still free, so an
 * existing file, valid or not, is never touched. Returns the file's path.
 * @param {ProfileHome} target
 */
export const ensureProfileConfig = (target) => {
  const path = profileConfigPath(target);
  if (target.profile === "default" || isPresent(path)) return path;
  const home = join(target.maiaHome, "config.toml");
  const bytes = isPresent(home) ? readRegular(home).bytes : Buffer.alloc(0);
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const draft = `${path}.${randomBytes(6).toString("hex")}.draft`;
  // Opened here, so the cleanup below removes this call's draft alone.
  const descriptor = openSync(draft, "wx", 0o600);
  try {
    try {
      writeFileSync(descriptor, bytes);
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

/** Whether anything, a dangling link included, is at `path`. @param {string} path */
const isPresent = (path) =>
  lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/**
 * The bytes of the regular file `path` names, through links as the system
 * follows them, read from one descriptor. It opens without blocking and
 * checks the open file, so it refuses a FIFO, a device or a folder unread
 * and leaves it untouched.
 * @param {string} path
 */
const readRegular = (path) => {
  /** @type {number} */
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      throw new Error(`${path} links to a missing file; fix the link first.`);
    throw error;
  }
  try {
    const stats = fstatSync(descriptor);
    if (!stats.isFile())
      throw new Error(`${path} is not a regular file; set the key by hand.`);
    return { bytes: readFileSync(descriptor), stats };
  } finally {
    closeSync(descriptor);
  }
};

/**
 * The file a settings write replaces for the name `path`, with its text and
 * mode, or nothing while the name is free: the file the system reads for
 * that name, through every link. It refuses a link to a missing file,
 * anything but a regular file, a file with a second name, which a
 * replacement would split from it, a file the user cannot write, and bytes
 * that are not valid UTF-8, so an edit never replaces bytes it cannot read
 * back.
 * @param {string} path
 */
const currentSettings = (path) => {
  if (!isPresent(path)) return;
  const { bytes, stats } = readRegular(path);
  const file = realpathSync.native(path);
  const named = statSync(file);
  if (named.dev !== stats.dev || named.ino !== stats.ino)
    throw new Error(`${path} changed while it was read; try again.`);
  if (stats.nlink > 1)
    throw new Error(
      `${file} has more than one name, which a settings write would split; set the key by hand.`,
    );
  accessSync(file, constants.W_OK);
  return { file, mode: stats.mode, text: settingsText(file, bytes) };
};

/**
 * The text of the file's bytes, refused unless they are valid UTF-8. A
 * leading byte order mark stays part of the text.
 * @param {string} file @param {Buffer} bytes
 */
const settingsText = (file, bytes) => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new Error(`${file} is not valid UTF-8; set the key by hand.`);
  }
};

/**
 * Sets one `[node]` key of the profile's `config.toml` to a TOML literal,
 * creating what is missing (`ensureProfileConfig`); answers whether the file
 * changed, since a Node reads it at start. It renames a complete draft over
 * the file, so a write that fails partway changes no byte of it. The file
 * keeps its mode and a link stays a link; a new file is private to the
 * user. Writers do not lock: two at once can lose one's key.
 * @param {ProfileHome} target @param {string} key @param {string} value
 * @returns {boolean}
 */
export const writeNodeSetting = (target, key, value) => {
  mkdirSync(target.maiaHome, { mode: 0o700, recursive: true });
  const path = ensureProfileConfig(target);
  const current = currentSettings(path);
  const file = current?.file ?? path;
  const text = current?.text ?? "";
  const next = withNodeSetting(text, key, value);
  if (next === text) return false;
  const draft = `${file}.${randomBytes(6).toString("hex")}.draft`;
  const descriptor = openSync(draft, "wx", 0o600);
  try {
    try {
      writeFileSync(descriptor, next);
      // After the write, which clears a set-user or set-group bit.
      if (current) fchmodSync(descriptor, current.mode & 0o7777);
    } finally {
      closeSync(descriptor);
    }
    renameSync(draft, file);
    return true;
  } finally {
    rmSync(draft, { force: true });
  }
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

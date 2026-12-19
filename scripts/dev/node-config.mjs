import { randomBytes } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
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
 * file), or empty; it refuses a home file that is not a regular file. It writes a draft private to the user beside the file and links it
 * in while the name is still free, so an existing file, valid or not, is
 * never touched. Returns the file's path.
 * @param {ProfileHome} target
 */
export const ensureProfileConfig = (target) => {
  const path = profileConfigPath(target);
  if (target.profile === "default" || existsSync(path)) return path;
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const home = join(target.maiaHome, "config.toml");
  const bytes = existsSync(home) ? readFileSync(regularFile(home)) : "";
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

/**
 * The file a settings write replaces for the name `path`: the name itself
 * while nothing is there, else the file it names, through a link. It
 * refuses a link to a missing file, anything but a regular file, a file
 * with a second name, which a replacement would split from it, and a file
 * the user cannot write.
 * @param {string} path
 */
const settingsFile = (path) => {
  if (!existsSync(path) && !isLink(path)) return path;
  if (!existsSync(path))
    throw new Error(`${path} links to a missing file; fix the link first.`);
  const file = regularFile(realpathSync(path));
  if (statSync(file).nlink > 1)
    throw new Error(
      `${file} has more than one name, which a settings write would split; set the key by hand.`,
    );
  accessSync(file, constants.W_OK);
  return file;
};

/**
 * `path`, when it names a regular file. A FIFO, a device or a folder there
 * makes it throw before anything opens it, and stays untouched.
 * @param {string} path
 */
const regularFile = (path) => {
  if (!statSync(path).isFile())
    throw new Error(`${path} is not a regular file; set the key by hand.`);
  return path;
};

/**
 * The text of the file's bytes, refused unless they are valid UTF-8, so an
 * edit never replaces bytes it cannot read back. A leading byte order mark
 * stays part of the text.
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

/** @param {string} path */
const isLink = (path) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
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
  const file = settingsFile(ensureProfileConfig(target));
  const text = existsSync(file) ? settingsText(file, readFileSync(file)) : "";
  const next = withNodeSetting(text, key, value);
  if (next === text) return false;
  const draft = `${file}.${randomBytes(6).toString("hex")}.draft`;
  const descriptor = openSync(draft, "wx", 0o600);
  try {
    try {
      writeFileSync(descriptor, next);
      // After the write, which clears a set-user or set-group bit.
      if (existsSync(file))
        fchmodSync(descriptor, statSync(file).mode & 0o7777);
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

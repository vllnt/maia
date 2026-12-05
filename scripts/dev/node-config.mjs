import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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
 * Sets one `[node]` key of the `config.toml` in the Maia home `maiaHome` to a
 * TOML literal, creating the folder and the file when missing. Returns whether
 * the file changed, since the Node reads the table once, at start.
 * @param {string} maiaHome @param {string} key @param {string} value
 */
export const writeNodeSetting = (maiaHome, key, value) => {
  mkdirSync(maiaHome, { mode: 0o700, recursive: true });
  const path = join(maiaHome, "config.toml");
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const next = withNodeSetting(text, key, value);
  if (next === text) return false;
  writeFileSync(path, next, { mode: 0o600 });
  return true;
};

/**
 * Sets `port_range` under `[node]` in the `config.toml` of the Maia home
 * `maiaHome`, creating the folder and the file when missing, so a dev or lab
 * Node leases Session ports from its own block and no other.
 * @param {string} maiaHome @param {string} range
 */
export const writeNodePortRange = (maiaHome, range) => {
  writeNodeSetting(maiaHome, "port_range", `"${range}"`);
};

/**
 * The TOML literal of one `[node]` key in a `config.toml` text, or undefined
 * when the table or the key is absent.
 * @param {string} text @param {string} key
 */
export const nodeSettingOf = (text, key) => {
  const line = new RegExp(`^\\s*${key}\\s*=\\s*(.*?)\\s*(?:#.*)?$`, "u");
  const lines = text.split("\n");
  const header = lines.findIndex((row) => TABLE.exec(row)?.[1] === "node");
  if (header === -1) return;
  const rest = lines.slice(header + 1);
  const end = rest.findIndex((row) => TABLE.test(row));
  const table = end === -1 ? rest : rest.slice(0, end);
  return table.map((row) => line.exec(row)?.[1]).find(Boolean);
};

/** One `[node]` key of the `config.toml` in the Maia home, as its TOML literal. @param {string} maiaHome @param {string} key */
export const readNodeSetting = (maiaHome, key) => {
  const path = join(maiaHome, "config.toml");
  return existsSync(path)
    ? nodeSettingOf(readFileSync(path, "utf8"), key)
    : undefined;
};

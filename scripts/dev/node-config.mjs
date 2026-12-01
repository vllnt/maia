import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TABLE = /^\s*\[([^\]]*)\]\s*(?:#.*)?$/u;
const PORT_RANGE = /^\s*port_range\s*=/u;

/**
 * The text of a `config.toml` with `port_range` under `[node]` set to `range`:
 * the new line takes the place of the table's `port_range` line, else goes
 * right under the `[node]` header, else ends the file in a new `[node]`
 * table. Every other line stays unchanged.
 * @param {string} text @param {string} range
 */
export const withNodePortRange = (text, range) => {
  const entry = `port_range = "${range}"`;
  const lines = text === "" ? [] : text.replace(/\n$/u, "").split("\n");
  const header = lines.findIndex((line) => TABLE.exec(line)?.[1] === "node");
  if (header === -1) {
    return `${[...lines, ...(lines.length === 0 ? [] : [""]), "[node]", entry].join("\n")}\n`;
  }
  const next = lines.findIndex(
    (line, index) => index > header && TABLE.test(line),
  );
  const end = next === -1 ? lines.length : next;
  const existing = lines.findIndex(
    (line, index) => index > header && index < end && PORT_RANGE.test(line),
  );
  return `${(existing === -1
    ? lines.toSpliced(header + 1, 0, entry)
    : lines.with(existing, entry)
  ).join("\n")}\n`;
};

/**
 * Sets `port_range` under `[node]` in the `config.toml` of the Maia home
 * `maiaHome`, creating the folder and the file when missing, so a dev or lab
 * Node leases Session ports from its own block and no other.
 * @param {string} maiaHome @param {string} range
 */
export const writeNodePortRange = (maiaHome, range) => {
  mkdirSync(maiaHome, { mode: 0o700, recursive: true });
  const path = join(maiaHome, "config.toml");
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  writeFileSync(path, withNodePortRange(text, range), { mode: 0o600 });
};

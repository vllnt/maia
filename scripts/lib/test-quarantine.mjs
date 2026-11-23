import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The flaky test quarantine (docs/contributing/testing.mdx#flaky-tests): its
 * data file and the list a Vitest configuration excludes. The rules that judge
 * the file are in scripts/quality/test-quarantine.mjs.
 */

const here = dirname(fileURLToPath(import.meta.url));
const quarantineFile = resolve(here, "../quality/test-quarantine.json");

/** Today in UTC, as `YYYY-MM-DD`. */
export const currentDate = () => new Date().toISOString().slice(0, 10);

/** A string field of an entry, trimmed, or "" when it has none. @param {unknown} entry @param {string} name */
export const entryField = (entry, name) => {
  const value =
    typeof entry === "object" && entry !== null
      ? Reflect.get(entry, name)
      : undefined;
  return typeof value === "string" ? value.trim() : "";
};

/**
 * The `entries` of the quarantine file. Throws when the file is missing, is
 * not JSON or holds no list.
 * @param {string} [file]
 * @returns {ReadonlyArray<unknown>}
 */
export const readEntries = (file = quarantineFile) => {
  const { entries } = /** @type {{ entries?: unknown }} */ (
    JSON.parse(readFileSync(file, "utf8"))
  );
  if (!Array.isArray(entries))
    throw new TypeError(`${file} must hold an "entries" list`);
  return /** @type {ReadonlyArray<unknown>} */ (entries);
};

/**
 * The quarantined test files of one package, relative to it, for Vitest's
 * `exclude`. An entry past its expiry is not listed, so its test runs again
 * while the check fails.
 * @param {string} packageDirectory
 * @param {Readonly<{ entries?: ReadonlyArray<unknown>; today?: string }>} [options]
 * @returns {ReadonlyArray<string>}
 */
export const quarantined = (
  packageDirectory,
  { entries = readEntries(), today = currentDate() } = {},
) => {
  const prefix = `${relative(resolve(here, "../.."), packageDirectory).replaceAll("\\", "/")}/`;
  return entries
    .map((entry) => ({
      expires: entryField(entry, "expires"),
      file: entryField(entry, "file"),
    }))
    .filter(({ expires, file }) => file.startsWith(prefix) && today <= expires)
    .map(({ file }) => file.slice(prefix.length));
};

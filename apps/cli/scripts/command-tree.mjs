import console from "node:console";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

/**
 * Generates command-tree rows from the protocol catalog lock: for each row
 * in `GENERATED_ROWS`, the usage line comes from the operation's input
 * schema in `packages/protocol/catalog/*.lock.json` and the CLI settings
 * below, and the availability from the descriptor's `releaseQualified`
 * (`1` while that is false). Every other line of the fragment stays as
 * written. It reads committed files alone, so it runs before any build.
 *
 * Usage: command-tree.mjs --check | --write
 *
 * `--check` (`pnpm check:static`) writes nothing: exit 0 when every row
 * matches, exit 1 when one is stale or a setting does not fit the catalog.
 * `--write` (`pnpm pins:write`) rewrites stale rows; the same inputs always
 * yield the same bytes, and a second run changes nothing.
 */

/**
 * What the catalog does not say about a row: its command path, which input
 * fields are positionals, the order of its options, a value placeholder
 * that replaces the schema's, and options the CLI reads itself. Every input
 * field is one positional or one option.
 * @typedef {{
 *   readonly file: string,
 *   readonly local?: ReadonlyArray<string>,
 *   readonly operation: string,
 *   readonly options: ReadonlyArray<string>,
 *   readonly path: string,
 *   readonly positionals?: ReadonlyArray<string>,
 *   readonly values?: Readonly<Record<string, string>>,
 * }} RowSetting
 */

/** @type {ReadonlyArray<RowSetting>} */
export const GENERATED_ROWS = [
  {
    file: "apps/cli/src/board/tree/tree.ts",
    local: ["[--as <agent>]"],
    operation: "board.task.list",
    options: [
      "workspaceId",
      "sessionId",
      "projectId",
      "inProjectId",
      "path",
      "state",
      "labels",
      "limit",
      "afterCursor",
    ],
    path: "board tasks list",
    values: { state: "<state>" },
  },
  {
    file: "apps/cli/src/board/tree/tree.ts",
    local: ["[--as <agent>]"],
    operation: "board.task.show",
    options: ["limit", "afterCursor"],
    path: "board tasks show",
    positionals: ["taskId"],
  },
];

/** @typedef {Readonly<Record<string, unknown>>} JsonNode */

const CATALOG = "packages/protocol/catalog";
const PROTOCOL_SOURCE = "packages/protocol/src";
const SCHEMA_REFERENCE = "#/schemas/";

/** @param {unknown} value @returns {value is JsonNode} */
const isNode = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A lock schema with every `#/schemas/` reference replaced by its target.
 * @param {Readonly<Record<string, unknown>>} schemas @param {unknown} node
 * @returns {unknown}
 */
const expand = (schemas, node) => {
  if (Array.isArray(node)) return node.map((each) => expand(schemas, each));
  if (!isNode(node)) return node;
  const reference = node.$ref;
  if (typeof reference === "string" && reference.startsWith(SCHEMA_REFERENCE))
    return expand(schemas, schemas[reference.slice(SCHEMA_REFERENCE.length)]);
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, expand(schemas, value)]),
  );
};

/**
 * The expanded input schema of each operation in the catalog lock.
 * @param {string} root @returns {ReadonlyMap<string, JsonNode>}
 */
export const readCatalogInputs = (root) =>
  new Map(
    readdirSync(join(root, CATALOG))
      .filter((name) => name.endsWith(".lock.json"))
      .sort()
      .flatMap((name) => {
        /** @type {{ operations: ReadonlyArray<{ id: string, input: string }>, schemas: Readonly<Record<string, unknown>> }} */
        const shard = JSON.parse(
          readFileSync(join(root, CATALOG, name), "utf8"),
        );
        return shard.operations.map(({ id, input }) => {
          const schema = expand(shard.schemas, shard.schemas[input]);
          return /** @type {const} */ ([id, isNode(schema) ? schema : {}]);
        });
      }),
  );

/** @param {string} directory @returns {ReadonlyArray<string>} */
const sourceFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });

/**
 * `releaseQualified` of an operation's descriptor, read from protocol
 * source: the one descriptor whose `method` names it.
 * @param {string} root @param {string} operation @returns {boolean}
 */
export const readReleaseQualified = (root, operation) => {
  const marker = `method: ${JSON.stringify(operation)},`;
  const found = sourceFiles(join(root, PROTOCOL_SOURCE)).flatMap((path) => {
    const source = readFileSync(path, "utf8");
    const start = source.indexOf(marker);
    if (start === -1) return [];
    const next = source.indexOf("method: ", start + marker.length);
    const body = source.slice(start, next === -1 ? source.length : next);
    const value = /\breleaseQualified: (true|false),/u.exec(body)?.[1];
    return value === undefined ? [] : [value === "true"];
  });
  if (found.length !== 1)
    throw new Error(
      `${operation}: expected one protocol descriptor with releaseQualified, found ${String(found.length)}`,
    );
  return found[0] === true;
};

/** @param {string} text */
const kebab = (text) =>
  text.replaceAll(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();

/** The schema of a field without its `null` branch. @param {unknown} node @returns {JsonNode} */
const present = (node) => {
  if (!isNode(node)) return {};
  const branches = node.anyOf;
  if (!Array.isArray(branches)) return node;
  const kept = branches.filter(
    (branch) => !isNode(branch) || branch.type !== "null",
  );
  const [only] = kept;
  return kept.length === 1 && isNode(only) ? only : node;
};

/** The value placeholder a schema gives. @param {JsonNode} node @param {string} name */
const placeholderOf = (node, name) => {
  if (
    node.type === "integer" &&
    typeof node.minimum === "number" &&
    typeof node.maximum === "number"
  )
    return `<${String(node.minimum)}..${String(node.maximum)}>`;
  if (Array.isArray(node.enum)) return `<${node.enum.join("|")}>`;
  const properties = isNode(node.properties)
    ? Object.keys(node.properties)
    : [];
  if (node.type === "object" && properties.sort().join(",") === "key,value")
    return "<key=value>";
  return `<${kebab(name)}>`;
};

/**
 * One option token: `xCursor` reads `--x <cursor>`, `xId` reads
 * `--x <entity-id>` with the last word as the entity, an array repeats a
 * singular option, and a field the schema does not require is optional.
 * @param {{ readonly field: string, readonly required: boolean, readonly schema: unknown, readonly value: string | undefined }} input
 */
const optionToken = ({ field, required, schema, value }) => {
  const node = present(schema);
  let name = kebab(field);
  let placeholder = placeholderOf(node, field);
  let repeat = "";
  if (field.endsWith("Cursor")) {
    name = kebab(field.slice(0, -"Cursor".length));
    placeholder = "<cursor>";
  } else if (field.endsWith("Id")) {
    name = kebab(field.slice(0, -"Id".length));
    placeholder = `<${name.split("-").at(-1) ?? name}-id>`;
  } else if (node.type === "array") {
    name = name.replace(/s$/u, "");
    placeholder = placeholderOf(present(node.items), name);
    repeat = "...";
  }
  const body = `--${name} ${value ?? placeholder}${repeat}`;
  return required ? body : `[${body}]`;
};

/** @param {string} field */
const positionalToken = (field) =>
  field.endsWith("Id")
    ? `<${kebab(field.slice(0, -"Id".length)).split("-").at(-1) ?? field}-id>`
    : `<${kebab(field)}>`;

/**
 * A row's usage from its operation's input schema and its settings. A field
 * the settings leave out, or a setting the schema lacks, is an error.
 * @param {JsonNode} input @param {RowSetting} setting @returns {string}
 */
export const renderUsage = (input, setting) => {
  const properties = isNode(input.properties) ? input.properties : {};
  const required = new Set(Array.isArray(input.required) ? input.required : []);
  const positionals = setting.positionals ?? [];
  const named = [...positionals, ...setting.options];
  const fields = Object.keys(properties);
  const missing = fields.filter((field) => !named.includes(field));
  const unknown = named.filter((field) => !fields.includes(field));
  if (
    missing.length > 0 ||
    unknown.length > 0 ||
    new Set(named).size !== named.length
  )
    throw new Error(
      `${setting.operation}: the CLI settings name ${JSON.stringify(named)} but the catalog input has ${JSON.stringify(fields)}; give every input field one setting in apps/cli/scripts/command-tree.mjs`,
    );
  return [
    setting.path,
    ...positionals.map(positionalToken),
    ...setting.options.map((field) =>
      optionToken({
        field,
        required: required.has(field),
        schema: properties[field],
        value: setting.values?.[field],
      }),
    ),
    ...(setting.local ?? []),
  ].join(" ");
};

/**
 * The fragment with each named row's usage and availability lines replaced.
 * A row is the one leaf whose operation line is the operation alone.
 * @param {string} source
 * @param {ReadonlyArray<{ readonly availability: 0 | 1, readonly operation: string, readonly usage: string }>} rows
 * @returns {string}
 */
export const renderFragment = (source, rows) =>
  rows.reduce((text, { availability, operation, usage }) => {
    const anchor = `\n      ${JSON.stringify(operation)},\n`;
    const at = text.indexOf(anchor);
    if (at === -1 || text.slice(at + 1).includes(anchor))
      throw new Error(
        `${operation}: expected one tree row with that operation`,
      );
    const head = text.lastIndexOf('\n    [\n      "', at);
    const lines = text.slice(head + 1, at).split("\n");
    if (head === -1 || lines.length !== 3)
      throw new Error(
        `${operation}: the row does not start with a usage and an availability`,
      );
    const row = [
      "    [",
      `      ${JSON.stringify(usage)},`,
      `      ${String(availability)},`,
    ].join("\n");
    return `${text.slice(0, head + 1)}${row}${text.slice(at)}`;
  }, source);

/**
 * Each fragment the settings name: its committed text and the text the catalog gives.
 * @param {string} root @param {ReadonlyArray<RowSetting>} settings
 * @returns {ReadonlyArray<{ readonly current: string, readonly expected: string, readonly file: string }>}
 */
export const planCommandTree = (root, settings) => {
  const inputs = readCatalogInputs(root);
  const files = [...new Set(settings.map(({ file }) => file))];
  return files.map((file) => {
    const current = readFileSync(join(root, file), "utf8");
    const rows = settings
      .filter((setting) => setting.file === file)
      .map((setting) => {
        const input = inputs.get(setting.operation);
        if (input === undefined)
          throw new Error(`${setting.operation}: not in the catalog lock`);
        return {
          availability: readReleaseQualified(root, setting.operation)
            ? /** @type {const} */ (0)
            : /** @type {const} */ (1),
          operation: setting.operation,
          usage: renderUsage(input, setting),
        };
      });
    return { current, expected: renderFragment(current, rows), file };
  });
};

/**
 * Compares each generated fragment with the committed one, and with
 * `--write` rewrites the stale ones. `--check` never writes.
 * @param {{
 *   readonly mode: "--check" | "--write",
 *   readonly root: string,
 *   readonly settings?: ReadonlyArray<RowSetting>,
 * }} input
 * @returns {0 | 1}
 */
export const syncCommandTree = ({ mode, root, settings = GENERATED_ROWS }) => {
  /** @type {ReadonlyArray<{ readonly current: string, readonly expected: string, readonly file: string }>} */
  let plan;
  try {
    plan = planCommandTree(root, settings);
  } catch (error) {
    console.error(
      `command-tree: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
  const stale = plan.filter(({ current, expected }) => current !== expected);
  if (mode === "--write") {
    stale.forEach(({ expected, file }) => {
      writeFileSync(join(root, file), expected);
    });
    return 0;
  }
  stale.forEach(({ file }) => {
    console.error(
      `${file}: a generated command-tree row does not match the catalog lock: run \`pnpm pins:write\` and commit the file.`,
    );
  });
  return stale.length === 0 ? 0 : 1;
};

const entry = process.argv[1];
if (
  typeof entry === "string" &&
  resolve(entry) === fileURLToPath(import.meta.url)
) {
  const mode = process.argv.slice(2).join(" ");
  if (mode === "--check" || mode === "--write") {
    process.exitCode = syncCommandTree({
      mode,
      root: fileURLToPath(new URL("../../..", import.meta.url)),
    });
  } else {
    console.error("Usage: command-tree.mjs --check | --write");
    process.exitCode = 1;
  }
}

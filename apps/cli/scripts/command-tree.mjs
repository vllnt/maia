import console from "node:console";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { optionOccurrences } from "../../../scripts/quality/cli-grammar.mjs";

/**
 * Generates command-tree usage lines from the protocol catalog lock: for
 * each row in `GENERATED_ROWS`, the usage comes from the operation's input
 * schema in the `.lock.json` files under `packages/protocol/catalog` and the CLI settings
 * below. Every other line stays as written, availability included: the
 * node operation registry owns it and `src/command-tree/tree.test.ts`
 * checks it. It reads committed files alone, so it runs before any build.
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
 * that replaces the schema's, options the CLI reads itself, and fields the
 * CLI fills in when the caller leaves them out, each with the placeholder
 * of the one optional option of its own name that the row then gets. Every
 * input field is one positional, one option or one filled field, and no
 * flag appears twice.
 * @typedef {{
 *   readonly file: string,
 *   readonly filled?: Readonly<Record<string, string>>,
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
  ...["cancel", "reopen"].map((verb) => ({
    file: "apps/cli/src/board/tree/tree.ts",
    filled: { commandId: "<id>" },
    operation: `board.task.${verb}`,
    options: ["expectedRevision", "as"],
    path: `board tasks ${verb}`,
    positionals: ["taskId"],
    values: { as: "<agent>", expectedRevision: "<revision>" },
  })),
];

/** @typedef {Readonly<Record<string, unknown>>} JsonNode */

const CATALOG = "packages/protocol/catalog";
const SCHEMA_REFERENCE = "#/schemas/";

/** @param {unknown} value @returns {value is JsonNode} */
const isNode = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A schema of operation `id` with every `$ref` replaced by its target. A
 * reference that is not `#/schemas/<key>`, names no schema, or leads back
 * to itself fails.
 * @param {{ readonly id: string, readonly node: unknown, readonly schemas: Readonly<Record<string, unknown>>, readonly seen: ReadonlySet<string> }} input
 * @returns {unknown}
 */
const expand = ({ id, node, schemas, seen }) => {
  if (Array.isArray(node))
    return node.map((each) => expand({ id, node: each, schemas, seen }));
  if (!isNode(node)) return node;
  const reference = node.$ref;
  if (reference === undefined)
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [
        key,
        expand({ id, node: value, schemas, seen }),
      ]),
    );
  const key =
    typeof reference === "string" && reference.startsWith(SCHEMA_REFERENCE)
      ? reference.slice(SCHEMA_REFERENCE.length)
      : "";
  if (!Object.hasOwn(schemas, key))
    throw new Error(`${id}: ${String(reference)} names no schema in the lock`);
  if (seen.has(key))
    throw new Error(`${id}: ${String(reference)} refers back to itself`);
  const next = new Set([...seen, key]);
  return expand({ id, node: schemas[key], schemas, seen: next });
};

/**
 * An operation's expanded input schema; it fails without an object of
 * properties.
 * @param {{ readonly id: string, readonly input: string, readonly schemas: Readonly<Record<string, unknown>> }} entry
 * @returns {JsonNode}
 */
const inputSchema = ({ id, input, schemas }) => {
  const node = { $ref: `${SCHEMA_REFERENCE}${input}` };
  const schema = expand({ id, node, schemas, seen: new Set() });
  if (!isNode(schema) || !isNode(schema.properties))
    throw new Error(`${id}: the input schema has no properties`);
  return schema;
};

/**
 * The expanded input schema of each named operation in the catalog lock.
 * An operation named twice, found in no shard or in two, or an input schema
 * without an object of properties, fails.
 * @param {string} root @param {ReadonlyArray<string>} operations
 * @returns {ReadonlyMap<string, JsonNode>}
 */
export const readCatalogInputs = (root, operations) => {
  const found = readdirSync(join(root, CATALOG), {
    encoding: "utf8",
    recursive: true,
  })
    .filter((name) => name.endsWith(".lock.json"))
    .sort()
    .flatMap((name) => {
      /** @type {{ operations: ReadonlyArray<{ id: string, input: string }>, schemas: Readonly<Record<string, unknown>> }} */
      const shard = JSON.parse(readFileSync(join(root, CATALOG, name), "utf8"));
      return shard.operations
        .filter(({ id }) => operations.includes(id))
        .map(
          ({ id, input }) =>
            /** @type {const} */ ([
              id,
              inputSchema({ id, input, schemas: shard.schemas }),
            ]),
        );
    });
  operations.forEach((operation) => {
    const counts = [operations, found.map(([id]) => id)].map(
      (ids) => ids.filter((id) => id === operation).length,
    );
    if (counts.join(",") !== "1,1")
      throw new Error(
        `${operation}: expected one setting and one catalog lock entry, found ${counts.join(" and ")}`,
      );
  });
  return new Map(found);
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
 * A field's value placeholder: `xCursor` reads `<cursor>`, `xId` reads
 * `<entity-id>` with the last word as the entity, any other the schema's.
 * @param {{ readonly field: string, readonly name: string, readonly node: JsonNode }} input
 */
const valueOf = ({ field, name, node }) => {
  if (field.endsWith("Cursor")) return "<cursor>";
  if (field.endsWith("Id"))
    return `<${kebab(field).split("-").at(-2) ?? name}-id>`;
  return placeholderOf(node, name);
};

/**
 * One option token: `xCursor` and `xId` read `--x`, an array repeats a
 * singular option, and a field the schema does not require is optional.
 * @param {{ readonly field: string, readonly required: boolean, readonly schema: unknown, readonly value: string | undefined }} input
 */
const optionToken = ({ field, required, schema, value }) => {
  const node = present(schema);
  const name = kebab(field.replace(/(Cursor|Id)$/u, ""));
  const many = node.type === "array" && !/(Cursor|Id)$/u.test(field);
  const option = many ? name.replace(/s$/u, "") : name;
  const items = many ? present(node.items) : node;
  const placeholder = value ?? valueOf({ field, name: option, node: items });
  const body = `--${option} ${placeholder}${many ? "..." : ""}`;
  return required ? body : `[${body}]`;
};

/**
 * Fails when a filled field's placeholder is not one `<name>`, with the
 * name pattern of `src/command-tree/usage/grammar.ts`: any other text would read
 * as a choice, a list or part of the next option, and `--help --json` would
 * type the option wrong.
 * @param {RowSetting} setting
 */
const checkFilled = (setting) => {
  const valueless = Object.entries(setting.filled ?? {})
    .filter(([, placeholder]) => !/^<[a-z0-9.-]+>$/u.test(placeholder))
    .map(([field]) => field);
  if (valueless.length > 0)
    throw new Error(
      `${setting.operation}: the filled ${JSON.stringify(valueless)} need a placeholder of the form <name>; fix it in apps/cli/scripts/command-tree.mjs`,
    );
};

/**
 * Fails when a row's usage names one flag twice, short or long, as when a
 * local option repeats a generated one. Text inside a value placeholder
 * names no flag: the grammar check reads the usage the same way.
 * @param {string} operation @param {string} usage
 */
const checkFlags = (operation, usage) => {
  const flags = optionOccurrences(usage);
  const repeated = new Set(
    flags.filter((flag, at) => flags.indexOf(flag) !== at),
  );
  if (repeated.size > 0)
    throw new Error(
      `${operation}: the usage spells ${JSON.stringify([...repeated])} twice; read each option from one setting in apps/cli/scripts/command-tree.mjs`,
    );
};

/**
 * Fails when a setting does not fit the catalog input: a field the settings
 * leave out, a setting the schema lacks, an optional field read as a
 * positional, a filled field whose placeholder is not one value, or a value
 * for no option.
 * @param {{ readonly fields: ReadonlyArray<string>, readonly required: ReadonlySet<unknown>, readonly setting: RowSetting }} input
 */
const checkSetting = ({ fields, required, setting }) => {
  const positionals = setting.positionals ?? [];
  const filled = Object.keys(setting.filled ?? {});
  const named = [...positionals, ...setting.options, ...filled];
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
  const optional = positionals.filter((field) => !required.has(field));
  if (optional.length > 0)
    throw new Error(
      `${setting.operation}: the catalog makes ${JSON.stringify(optional)} optional, so it cannot be a positional; make it an option in apps/cli/scripts/command-tree.mjs`,
    );
  checkFilled(setting);
  const stale = Object.keys(setting.values ?? {}).filter(
    (field) => !setting.options.includes(field),
  );
  if (stale.length > 0)
    throw new Error(
      `${setting.operation}: the values ${JSON.stringify(stale)} name no option; remove them from apps/cli/scripts/command-tree.mjs`,
    );
};

/**
 * A row's usage from its operation's input schema and its settings.
 * @param {JsonNode} input @param {RowSetting} setting @returns {string}
 */
export const renderUsage = (input, setting) => {
  const properties = isNode(input.properties) ? input.properties : {};
  const required = new Set(Array.isArray(input.required) ? input.required : []);
  checkSetting({ fields: Object.keys(properties), required, setting });
  const positionals = setting.positionals ?? [];
  const tokens = [
    setting.path,
    ...positionals.map((field) =>
      valueOf({ field, name: kebab(field), node: {} }),
    ),
    ...setting.options.map((field) =>
      optionToken({
        field,
        required: required.has(field),
        schema: properties[field],
        value: setting.values?.[field],
      }),
    ),
    ...Object.entries(setting.filled ?? {}).map(
      ([field, placeholder]) => `[--${kebab(field)} ${placeholder}]`,
    ),
    ...(setting.local ?? []),
  ];
  const usage = tokens.join(" ");
  checkFlags(setting.operation, usage);
  return usage;
};

/**
 * The fragment with each named row's usage line replaced. A row is the one
 * leaf whose operation line is the operation alone, after its usage and
 * availability lines; the availability line stays as written.
 * @param {string} source
 * @param {ReadonlyArray<{ readonly operation: string, readonly usage: string }>} rows
 * @returns {string}
 */
export const renderFragment = (source, rows) =>
  rows.reduce((text, { operation, usage }) => {
    const anchor = `\n      ${JSON.stringify(operation)},\n`;
    const at = text.indexOf(anchor);
    if (at === -1 || text.slice(at + 1).includes(anchor))
      throw new Error(
        `${operation}: expected one tree row with that operation`,
      );
    const head = text.lastIndexOf('\n    [\n      "', at);
    const lines = text.slice(head + 1, at).split("\n");
    const availability = lines[2];
    if (
      head === -1 ||
      lines.length !== 3 ||
      availability === undefined ||
      !/^ {6}[01],$/u.test(availability)
    )
      throw new Error(
        `${operation}: the row does not start with a usage and an availability`,
      );
    const row = ["    [", `      ${JSON.stringify(usage)},`, availability];
    return `${text.slice(0, head + 1)}${row.join("\n")}${text.slice(at)}`;
  }, source);

/**
 * Each fragment the settings name: its committed text and the text the catalog gives.
 * @param {string} root @param {ReadonlyArray<RowSetting>} settings
 * @returns {ReadonlyArray<{ readonly current: string, readonly expected: string, readonly file: string }>}
 */
export const planCommandTree = (root, settings) => {
  const inputs = readCatalogInputs(
    root,
    settings.map(({ operation }) => operation),
  );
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

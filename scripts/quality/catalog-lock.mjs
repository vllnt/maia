import console from "node:console";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

/**
 * The catalog lock: one `packages/protocol/catalog/<domain>.lock.json` per
 * feature of the operation registry. Each entry records an operation's
 * risk, scope, surfaces, the protocol version it entered the lock under and
 * the digests of its input, output and error JSON Schema, which
 * `packages/protocol/src/feature/testing/catalog.ts` exports from Effect
 * Schema. The shard keeps those schemas, so `--check` compares structure:
 * it exits 1 on a removed operation, field or union member, an added
 * required field, a field that turns required or optional, a narrowed
 * literal set, a changed risk or scope, a dropped surface, any change to a
 * constraint JSON Schema cannot express, and any other difference it cannot
 * prove additive. An added operation, optional field, literal, union member
 * or surface passes, with a notice that `--write` records it. A schema the
 * exporter cannot write fails closed.
 *
 * Usage: catalog-lock.mjs --check | --write
 */

export const CATALOG_LOCK_SCHEMA_VERSION = "maia.catalog-lock/v1";
export const catalogDirectory = join(
  repositoryRoot,
  "packages/protocol/catalog",
);
const lockSuffix = ".lock.json";
/** A subtree this long that repeats within a shard goes to `schemas` once. */
const sharedSubtreeLength = 256;
const schemaReference = "#/schemas/";
const opaqueKey = "x-maia-opaque";
/** @type {ReadonlyArray<Role>} */
const roles = ["input", "output", "error"];
const annotationKeys = new Set([
  "$comment",
  "default",
  "description",
  "examples",
  "title",
]);
const fix =
  "keep the old contract, or, if the break is intended, run `node scripts/quality/catalog-lock.mjs --write` and say why in the pull request";

/**
 * @typedef {Readonly<Record<string, unknown>>} JsonObject
 * @typedef {Readonly<{ failure: string } | { schema: JsonObject }>} Exported
 * @typedef {"error" | "input" | "output"} Role
 * @typedef {Readonly<{ domain: string; error: Exported; id: string; input: Exported; output: Exported; risk: string; scope: ReadonlyArray<string>; surfaces: ReadonlyArray<string> }>} CatalogOperation
 * @typedef {Readonly<{ error: string; id: string; input: string; output: string; risk: string; scope: ReadonlyArray<string>; since: string; surfaces: ReadonlyArray<string> }>} LockEntry
 * @typedef {Readonly<{ domain: string; operations: ReadonlyArray<LockEntry>; schemas: Readonly<Record<string, unknown>>; schemaVersion: string }>} Shard
 * @typedef {Readonly<{ additive: ReadonlyArray<string>; breaking: ReadonlyArray<string> }>} Findings
 * @typedef {Readonly<{ domain: string; entry: LockEntry; schemas: ReadonlyMap<string, JsonObject> }>} Locked
 */

/** @param {unknown} value @returns {value is JsonObject} */
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value @returns {ReadonlyArray<unknown>} */
const listOf = (value) => (Array.isArray(value) ? value : []);

/** Sorted keys at every depth, so equal schemas serialize alike. @param {unknown} value @returns {unknown} */
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, canonical(value[key])]),
  );
};

/** @param {unknown} value */
const textOf = (value) => JSON.stringify(canonical(value));

/** @param {unknown} value */
const digestOf = (value) =>
  `sha256:${createHash("sha256").update(textOf(value)).digest("hex")}`;

/** @param {unknown} left @param {unknown} right */
const same = (left, right) => textOf(left) === textOf(right);

const none = /** @type {Findings} */ ({ additive: [], breaking: [] });

/** @param {Findings} left @param {Findings} right @returns {Findings} */
const merge = (left, right) => ({
  additive: [...left.additive, ...right.additive],
  breaking: [...left.breaking, ...right.breaking],
});

/** @param {string} message @returns {Findings} */
const breaks = (message) => ({ additive: [], breaking: [message] });

/** The values a literal set admits: a const, an enum or a union of them. @param {unknown} node @returns {ReadonlyArray<string> | undefined} */
const literalsOf = (node) => {
  if (!isObject(node)) return;
  if ("const" in node) return [JSON.stringify(node.const)];
  if (Array.isArray(node.enum))
    return node.enum.map((value) => JSON.stringify(value));
  if (!Array.isArray(node.anyOf)) return;
  const branches = node.anyOf.map((branch) => literalsOf(branch));
  return branches.every((branch) => branch !== undefined)
    ? branches.flat()
    : undefined;
};

/** @param {JsonObject} node @param {ReadonlyArray<string>} keys @returns {JsonObject} */
const without = (node, keys) =>
  Object.fromEntries(
    Object.entries(node).filter(
      ([key]) => !keys.includes(key) && !annotationKeys.has(key),
    ),
  );

/** The const-valued properties of an object member, its discriminator. @param {unknown} member */
const signatureOf = (member) =>
  isObject(member) && isObject(member.properties)
    ? Object.entries(member.properties)
        .filter(([, property]) => literalsOf(property)?.length === 1)
        .map(([key, property]) => `${key}=${String(literalsOf(property))}`)
        .toSorted()
        .join(",")
    : "";

/** @param {unknown} member */
const nameOf = (member) => signatureOf(member) || JSON.stringify(member);

/**
 * Pairs changed union members: the same discriminator, or the single member
 * left on each side.
 * @param {ReadonlyArray<unknown>} left @param {ReadonlyArray<unknown>} right
 */
const pairMembers = (left, right) => {
  const unpaired = [...right];
  /** @type {Array<readonly [unknown, unknown, string]>} */
  const pairs = [];
  const dropped = left.filter((member) => {
    const signature = signatureOf(member);
    const single = left.length === 1 && unpaired.length === 1 ? 0 : -1;
    const index =
      signature === ""
        ? single
        : unpaired.findIndex((other) => signatureOf(other) === signature);
    if (index === -1) return true;
    pairs.push([member, unpaired[index], signature || "member"]);
    unpaired.splice(index, 1);
    return false;
  });
  return { added: unpaired, dropped, pairs };
};

/** @param {ReadonlyArray<unknown>} before @param {ReadonlyArray<unknown>} after @param {string} path @returns {Findings} */
const compareUnion = (before, after, path) => {
  const { added, dropped, pairs } = pairMembers(
    before.filter((member) => !after.some((other) => same(member, other))),
    after.filter((member) => !before.some((other) => same(member, other))),
  );
  return [
    ...pairs.map(([old, next, signature]) =>
      compareSchemas(old, next, `${path}|${signature}`),
    ),
    {
      additive: added.map(
        (member) => `${path}: adds the union member ${nameOf(member)}`,
      ),
      breaking: dropped.map(
        (member) => `${path}: drops the union member ${nameOf(member)}`,
      ),
    },
  ].reduce(merge, none);
};

/** @param {JsonObject} before @param {JsonObject} after @param {string} path @returns {Findings} */
const compareFields = (before, after, path) => {
  const old = isObject(before.properties) ? before.properties : {};
  const next = isObject(after.properties) ? after.properties : {};
  const wasRequired = new Set(listOf(before.required));
  const isRequired = new Set(listOf(after.required));
  const kept = Object.keys(old).filter((key) => key in next);
  const added = Object.keys(next).filter((key) => !(key in old));
  return [
    ...kept.map((key) => compareSchemas(old[key], next[key], `${path}.${key}`)),
    {
      additive: added
        .filter((key) => !isRequired.has(key))
        .map((key) => `${path}: adds the optional field ${key}`),
      breaking: [
        ...Object.keys(old)
          .filter((key) => !(key in next))
          .map((key) => `${path}: removes the field ${key}`),
        ...added
          .filter((key) => isRequired.has(key))
          .map((key) => `${path}: adds the required field ${key}`),
        ...kept
          .filter((key) => wasRequired.has(key) !== isRequired.has(key))
          .map(
            (key) =>
              `${path}: the field ${key} turns ${isRequired.has(key) ? "required" : "optional"}`,
          ),
      ],
    },
  ].reduce(merge, none);
};

/**
 * The rest of two nodes, without the keys a caller compared.
 * @param {ReadonlyArray<string>} keys
 * @returns {(before: JsonObject, after: JsonObject, path: string) => Findings}
 */
const compareRest = (keys) => (before, after, path) =>
  compareSchemas(without(before, keys), without(after, keys), path);

/** @param {ReadonlyArray<string>} before @param {ReadonlyArray<string>} after @param {string} path @returns {Findings} */
const compareLiterals = (before, after, path) => ({
  additive: after
    .filter((value) => !before.includes(value))
    .map((value) => `${path}: admits ${value}`),
  breaking: before
    .filter((value) => !after.includes(value))
    .map((value) => `${path}: no longer admits ${value}`),
});

/** Any other key: nested schemas compare, every other difference breaks. @param {JsonObject} before @param {JsonObject} after @param {string} path @returns {Findings} */
const compareKeys = (before, after, path) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => !annotationKeys.has(key) && !same(before[key], after[key]))
    .toSorted()
    .map((key) =>
      isObject(before[key]) && isObject(after[key])
        ? compareSchemas(before[key], after[key], `${path}.${key}`)
        : breaks(`${path}: ${key} changes`),
    )
    .reduce(merge, none);

/**
 * The structural difference between two exported JSON Schemas. Whatever it
 * cannot prove additive breaks.
 * @param {unknown} before @param {unknown} after @param {string} path @returns {Findings}
 */
export const compareSchemas = (before, after, path) => {
  if (same(before, after)) return none;
  if (!isObject(before) || !isObject(after)) return breaks(`${path}: changes`);
  const oldLiterals = literalsOf(before);
  const newLiterals = literalsOf(after);
  if (oldLiterals !== undefined && newLiterals !== undefined)
    return merge(
      compareLiterals(oldLiterals, newLiterals, path),
      compareRest(["anyOf", "const", "enum"])(before, after, path),
    );
  if (isObject(before.properties) || isObject(after.properties))
    return merge(
      compareFields(before, after, path),
      compareRest(["properties", "required"])(before, after, path),
    );
  if (Array.isArray(before.anyOf) && Array.isArray(after.anyOf))
    return merge(
      compareUnion(before.anyOf, after.anyOf, path),
      compareRest(["anyOf"])(before, after, path),
    );
  return compareKeys(before, after, path);
};

/**
 * Whether a schema had the opaque path (`.field`, `[]`, `{}`). A field
 * its `properties` lacks counts as new; any shape it cannot read counts as
 * there, so the doubt breaks.
 * @param {unknown} node @param {string} path @returns {boolean}
 */
const hasPath = (node, path) => {
  if (path === "" || !isObject(node)) return true;
  const members = listOf(node.anyOf);
  if (members.length > 0)
    return members.some((member) => hasPath(member, path));
  const [, step = "", rest = ""] =
    /^(\[\]|\{\}|\.[^.[{]+)(.*)$/u.exec(path) ?? [];
  if (step === "[]") return hasPath(node.items, rest);
  if (step === "{}") return hasPath(node.additionalProperties, rest);
  const key = step.slice(1);
  if (!isObject(node.properties)) return true;
  return key in node.properties && hasPath(node.properties[key], rest);
};

/**
 * Constraints JSON Schema cannot express, by label: one that goes or
 * changes breaks, and so does a new one on a node that was there before.
 * @param {JsonObject} before @param {JsonObject} after @param {string} label @returns {Findings}
 */
const compareOpaque = (before, after, label) => {
  const old = listOf(before[opaqueKey]).map(String);
  const next = listOf(after[opaqueKey]).map(String);
  const added = next.filter((item) => !old.includes(item));
  const onNewNode = added.filter(
    (item) => !hasPath(before, item.slice(0, item.indexOf(": "))),
  );
  return {
    additive: onNewNode.map(
      (item) => `${label}: adds the opaque constraint ${item}`,
    ),
    breaking: [
      ...old
        .filter((item) => !next.includes(item))
        .map(
          (item) => `${label}: drops or changes the opaque constraint ${item}`,
        ),
      ...added
        .filter((item) => !onNewNode.includes(item))
        .map((item) => `${label}: adds the opaque constraint ${item}`),
    ],
  };
};

/** @param {JsonObject} before @param {JsonObject} after @param {string} label @returns {Findings} */
const compareRole = (before, after, label) => {
  const found = merge(
    compareOpaque(before, after, label),
    compareRest([opaqueKey])(before, after, label),
  );
  return found.additive.length + found.breaking.length === 0
    ? { additive: [`${label}: changes annotations only`], breaking: [] }
    : found;
};

/** @param {ReadonlyArray<JsonObject>} roots @returns {ReadonlyMap<string, number>} */
const countSubtrees = (roots) => {
  /** @type {Map<string, number>} */
  const counts = new Map();
  /** @param {unknown} node */
  const count = (node) => {
    listOf(node).forEach(count);
    if (!isObject(node)) return;
    const text = JSON.stringify(node);
    counts.set(text, (counts.get(text) ?? 0) + 1);
    Object.values(node).forEach(count);
  };
  roots.forEach(count);
  return counts;
};

/** Each schema under its digest, a repeated subtree once behind a `$ref`. @param {ReadonlyMap<string, JsonObject>} roots */
const shareSubtrees = (roots) => {
  const counts = countSubtrees([...roots.values()]);
  /** @type {Record<string, unknown>} */
  const schemas = {};
  /** @param {unknown} node @param {boolean} root @returns {unknown} */
  const share = (node, root) => {
    if (Array.isArray(node)) return node.map((item) => share(item, false));
    if (!isObject(node)) return node;
    const text = JSON.stringify(node);
    if (
      !root &&
      text.length > sharedSubtreeLength &&
      (counts.get(text) ?? 0) > 1
    ) {
      const digest = digestOf(node);
      if (!(digest in schemas)) schemas[digest] = share(node, true);
      return { $ref: `${schemaReference}${digest}` };
    }
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [key, share(value, false)]),
    );
  };
  roots.forEach((node, digest) => {
    schemas[digest] = share(node, true);
  });
  return /** @type {Record<string, unknown>} */ (canonical(schemas));
};

/** @param {Exported} exported @param {string} label @returns {JsonObject} */
const schemaOf = (exported, label) => {
  if ("failure" in exported)
    throw new Error(
      `${label} JSON Schema cannot be exported: ${exported.failure}`,
    );
  return exported.schema;
};

/**
 * The shard of one domain. An entry keeps the protocol version it entered
 * the lock under.
 * @param {string} domain @param {ReadonlyArray<CatalogOperation>} operations @param {(id: string) => string} sinceOf
 * @returns {Shard}
 */
const buildShard = (domain, operations, sinceOf) => {
  /** @type {Map<string, JsonObject>} */
  const roots = new Map();
  /** @param {CatalogOperation} operation @param {Role} role */
  const store = (operation, role) => {
    const schema = canonical(
      schemaOf(operation[role], `${operation.id} ${role}`),
    );
    const digest = digestOf(schema);
    roots.set(digest, /** @type {JsonObject} */ (schema));
    return digest;
  };
  const entries = operations.map((operation) => ({
    error: store(operation, "error"),
    id: operation.id,
    input: store(operation, "input"),
    output: store(operation, "output"),
    risk: operation.risk,
    scope: operation.scope,
    since: sinceOf(operation.id),
    surfaces: operation.surfaces,
  }));
  return {
    domain,
    operations: entries,
    schemas: shareSubtrees(roots),
    schemaVersion: CATALOG_LOCK_SCHEMA_VERSION,
  };
};

/**
 * One shard per domain, in registry order.
 * @param {ReadonlyArray<CatalogOperation>} catalog @param {ReadonlyMap<string, LockEntry>} previous @param {string} version
 * @returns {ReadonlyArray<Shard>}
 */
export const buildShards = (catalog, previous, version) => {
  /** @param {string} id */
  const sinceOf = (id) => previous.get(id)?.since ?? version;
  return [...new Set(catalog.map(({ domain }) => domain))].map((domain) =>
    buildShard(
      domain,
      catalog.filter((operation) => operation.domain === domain),
      sinceOf,
    ),
  );
};

/**
 * Every locked schema, expanded and checked against its digest, so a hand
 * edit fails instead of passing.
 * @param {Shard} shard @returns {ReadonlyMap<string, JsonObject>}
 */
const expandShard = (shard) => {
  const name = `${shard.domain}${lockSuffix}`;
  if (shard.schemaVersion !== CATALOG_LOCK_SCHEMA_VERSION)
    throw new Error(
      `${name}: schemaVersion is not ${CATALOG_LOCK_SCHEMA_VERSION}; run --write`,
    );
  /** @param {unknown} node @returns {unknown} */
  const expand = (node) => {
    if (Array.isArray(node)) return node.map(expand);
    if (!isObject(node)) return node;
    if (typeof node.$ref === "string" && node.$ref.startsWith(schemaReference))
      return expand(shard.schemas[node.$ref.slice(schemaReference.length)]);
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [key, expand(value)]),
    );
  };
  const digests = new Set(
    shard.operations.flatMap((entry) => roles.map((role) => entry[role])),
  );
  return new Map(
    [...digests].map((digest) => {
      const schema = expand(shard.schemas[digest]);
      if (!isObject(schema) || digestOf(schema) !== digest)
        throw new Error(
          `${name}: the schema stored for ${digest} does not match its digest; run --write`,
        );
      return [digest, schema];
    }),
  );
};

/** @param {ReadonlyArray<string>} before @param {ReadonlyArray<string>} after @param {string} id @returns {Findings} */
const compareSurfaces = (before, after, id) => ({
  additive: after
    .filter((surface) => !before.includes(surface))
    .map((surface) => `${id}: adds the ${surface} surface`),
  breaking: before
    .filter((surface) => !after.includes(surface))
    .map((surface) => `${id}: drops the ${surface} surface`),
});

/** @param {LockEntry} entry @param {CatalogOperation} operation @param {string} domain @returns {Findings} */
const compareFacts = (
  entry,
  { domain: current, id, risk, scope, surfaces },
  domain,
) =>
  merge(compareSurfaces(entry.surfaces, surfaces, id), {
    additive:
      domain === current ? [] : [`${id}: moves from ${domain} to ${current}`],
    breaking: [
      ...(entry.risk === risk
        ? []
        : [`${id}: risk changes from ${entry.risk} to ${risk}`]),
      ...(same(entry.scope, scope)
        ? []
        : [
            `${id}: scope changes from [${entry.scope.join(", ")}] to [${scope.join(", ")}]`,
          ]),
    ],
  });

/** @param {CatalogOperation} operation @param {Locked | undefined} locked @returns {Findings} */
const compareOperation = (operation, locked) => {
  const failures = roles.flatMap((role) => {
    const exported = operation[role];
    return "failure" in exported
      ? [
          `${operation.id} ${role}: its JSON Schema cannot be exported (${exported.failure}), so no change to it can be classified`,
        ]
      : [];
  });
  if (failures.length > 0) return { additive: [], breaking: failures };
  if (locked === undefined)
    return { additive: [`${operation.id}: adds the operation`], breaking: [] };
  const { domain, entry, schemas } = locked;
  return [
    compareFacts(entry, operation, domain),
    ...roles.map((role) => {
      const schema = schemaOf(operation[role], `${operation.id} ${role}`);
      return digestOf(schema) === entry[role]
        ? none
        : compareRole(
            schemas.get(entry[role]) ?? {},
            schema,
            `${operation.id} ${role}`,
          );
    }),
  ].reduce(merge, none);
};

/**
 * The current catalog against the lock.
 * @param {ReadonlyArray<Shard>} shards @param {ReadonlyArray<CatalogOperation>} catalog @returns {Findings}
 */
export const checkCatalog = (shards, catalog) => {
  /** @type {ReadonlyMap<string, Locked>} */
  const locked = new Map(
    shards.flatMap((shard) => {
      const schemas = expandShard(shard);
      return shard.operations.map((entry) => [
        entry.id,
        { domain: shard.domain, entry, schemas },
      ]);
    }),
  );
  const current = new Set(catalog.map(({ id }) => id));
  const removed = [...locked.keys()]
    .filter((id) => !current.has(id))
    .map((id) => `${id}: removes the operation`);
  return catalog
    .map((operation) => compareOperation(operation, locked.get(operation.id)))
    .reduce(merge, { additive: [], breaking: removed });
};

/** `--check` exits 1 on any breaking change. @param {Findings} findings @returns {0 | 1} */
export const exitCodeOf = ({ breaking }) => (breaking.length > 0 ? 1 : 0);

/** @param {string} directory @returns {ReadonlyArray<Shard>} */
export const readShards = (directory) =>
  existsSync(directory)
    ? readdirSync(directory)
        .filter((name) => name.endsWith(lockSuffix))
        .toSorted()
        .map((name) => {
          /** @type {unknown} */
          const shard = JSON.parse(readFileSync(join(directory, name), "utf8"));
          return /** @type {Shard} */ (shard);
        })
    : [];

/** @param {string} directory @param {ReadonlyArray<Shard>} shards */
const writeShards = (directory, shards) => {
  mkdirSync(directory, { recursive: true });
  const names = new Set(shards.map(({ domain }) => `${domain}${lockSuffix}`));
  readdirSync(directory)
    .filter((name) => name.endsWith(lockSuffix) && !names.has(name))
    .forEach((name) => {
      rmSync(join(directory, name));
    });
  shards.forEach((shard) => {
    writeFileSync(
      join(directory, `${shard.domain}${lockSuffix}`),
      `${JSON.stringify(shard, undefined, 2)}\n`,
    );
  });
};

/**
 * Resolves a `.js` specifier of a protocol `.ts` module to its `.ts` file.
 * @type {import("node:module").ResolveHookSync}
 */
const resolveTypeScript = (specifier, context, next) => {
  const parent = context.parentURL ?? "";
  const candidate = new URL(
    `${specifier.slice(0, -3)}.ts`,
    parent || "file:///",
  );
  return specifier.startsWith(".") &&
    specifier.endsWith(".js") &&
    parent.endsWith(".ts") &&
    existsSync(fileURLToPath(candidate))
    ? {
        format: "module-typescript",
        shortCircuit: true,
        url: candidate.href,
      }
    : next(specifier, context);
};

/**
 * The catalog from protocol source, with Node's type stripping and each
 * `.js` specifier mapped to its `.ts` file, so the check needs no build.
 * @param {string} root
 * @returns {Promise<Readonly<{ catalog: ReadonlyArray<CatalogOperation>; version: string }>>}
 */
export const readCatalog = async (root) => {
  registerHooks({ resolve: resolveTypeScript });
  /** @param {string} path @returns {Promise<unknown>} */
  const load = (path) =>
    import(pathToFileURL(join(root, "packages/protocol/src", path)).href);
  const [catalog, policy] = await Promise.all([
    load("feature/testing/catalog.ts"),
    load("envelope/policy.ts"),
  ]);
  const { catalogOperations } =
    /** @type {{ catalogOperations: () => ReadonlyArray<CatalogOperation> }} */ (
      catalog
    );
  const { MAIA_PROTOCOL_VERSION } =
    /** @type {{ MAIA_PROTOCOL_VERSION: string }} */ (policy);
  return { catalog: catalogOperations(), version: MAIA_PROTOCOL_VERSION };
};

/** @param {string} title @param {ReadonlyArray<string>} lines */
const report = (title, lines) => {
  if (lines.length > 0)
    console.info([title, ...lines.map((line) => `  ${line}`)].join("\n"));
};

/** @param {ReadonlyArray<CatalogOperation>} catalog @param {ReadonlyArray<Shard>} shards @param {string} version */
const write = (catalog, shards, version) => {
  const previous = new Map(
    shards.flatMap(({ operations }) =>
      operations.map((entry) => [entry.id, entry]),
    ),
  );
  writeShards(catalogDirectory, buildShards(catalog, previous, version));
  console.info(
    `catalog lock: wrote ${String(catalog.length)} operations to packages/protocol/catalog`,
  );
};

/** @param {ReadonlyArray<CatalogOperation>} catalog @param {ReadonlyArray<Shard>} shards @returns {0 | 1} */
const check = (catalog, shards) => {
  if (shards.length === 0)
    throw new Error("packages/protocol/catalog holds no lock; run --write");
  const findings = checkCatalog(shards, catalog);
  report("catalog lock: breaking changes", findings.breaking);
  report(
    "catalog lock: additive changes the lock does not record yet (`--write` records them)",
    findings.additive,
  );
  const code = exitCodeOf(findings);
  if (code === 1)
    console.error(
      `catalog lock: ${String(findings.breaking.length)} breaking change(s); ${fix}`,
    );
  else
    console.info(
      `catalog lock: ${String(catalog.length)} operations, no breaking change`,
    );
  return code;
};

/** @param {string} mode @returns {Promise<0 | 1>} */
const run = async (mode) => {
  const { catalog, version } = await readCatalog(repositoryRoot);
  const shards = readShards(catalogDirectory);
  if (mode !== "--write") return check(catalog, shards);
  write(catalog, shards, version);
  return 0;
};

if (isDirectRun(import.meta.url)) {
  const mode = process.argv.slice(2).join(" ");
  if (mode === "--check" || mode === "--write") {
    try {
      process.exitCode = await run(mode);
    } catch (error) {
      console.error(
        `catalog lock: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exitCode = 1;
    }
  } else {
    console.error("Usage: catalog-lock.mjs --check | --write");
    process.exitCode = 1;
  }
}

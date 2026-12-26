import console from "node:console";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, posix, sep } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

/**
 * The catalog lock: one `packages/protocol/catalog/shard-NN/<domain>.lock.json`
 * per feature of the operation registry, ten to a shard folder, filled in
 * the sorted order of the domains. Each entry records an operation's
 * risk, scope, surfaces, the protocol version it entered the lock under and
 * the digests of its input, output and error JSON Schema, which
 * `packages/protocol/src/feature/testing/catalog.ts` exports from Effect
 * Schema. The shard keeps those schemas, so `--check` compares structure:
 * it exits 1 on a removed operation, field or union member, an added
 * required field, a field that turns required or optional, a narrowed
 * literal set, a changed risk or scope, a dropped surface, any change to a
 * constraint JSON Schema cannot express, and any other difference it cannot
 * prove additive. The SDK decodes outputs and errors strictly, so any
 * structural change to one breaks. An added operation or surface passes, and
 * so does an input that admits more: an optional field on a closed object, a
 * literal or a union member. Each passes with a notice that `--write`
 * records it. A schema the exporter cannot write fails closed, and so does a
 * lock file the manifest does not vouch for.
 *
 * Usage: catalog-lock.mjs --check | --write
 */

export const CATALOG_LOCK_SCHEMA_VERSION = "maia.catalog-lock/v1";
export const catalogDirectory = join(
  repositoryRoot,
  "packages/protocol/catalog",
);
const lockSuffix = ".lock.json";
export const manifestName = "manifest.json";
/** The most lock files one shard folder holds. */
export const shardCapacity = 10;
/** A subtree this long that repeats within a shard goes to `schemas` once. */
const sharedSubtreeLength = 40;
/** Hex digits of a shared subtree's digest that name it in `schemas`. */
const shortReferenceLength = 12;
const sincePattern = /^maia\.protocol\/v\d[\da-z]*$/u;
const schemaReference = "#/schemas/";
const opaqueKey = "x-maia-opaque";
/** @type {ReadonlyArray<Role>} */
const roles = ["input", "output", "error"];
const annotationKeys = new Set([
  "$comment",
  "description",
  "examples",
  "title",
]);
/**
 * Keywords whose schema admits more when it admits more, so a nested
 * comparison may call a change additive. A change under any other keyword
 * (`not`, `if`) breaks.
 */
const schemaKeys = new Set([
  "additionalItems",
  "additionalProperties",
  "contains",
  "items",
  "propertyNames",
]);
/** The keys a pure literal node may carry besides annotations. */
const literalKeys = new Set(["const", "enum", "type"]);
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
 * @typedef {Readonly<{ name: string; text: string }>} LockFile
 * @typedef {Readonly<{ files: ReadonlyArray<LockFile>; manifest: string | undefined }>} Lock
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

/** @param {unknown} value */
const jsonTypeOf = (value) => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number")
    return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
};

/** Whether a node's `type`, if any, admits every value it lists. @param {JsonObject} node @param {ReadonlyArray<unknown>} values */
const typeAdmits = (node, values) => {
  if (!("type" in node)) return true;
  const types = listOf(node.type).length > 0 ? listOf(node.type) : [node.type];
  return values.every((value) => {
    const type = jsonTypeOf(value);
    return (
      types.includes(type) || (type === "integer" && types.includes("number"))
    );
  });
};

/** A const or an enum with nothing else that constrains it. @param {JsonObject} node @returns {ReadonlyArray<string> | undefined} */
const ownLiteralsOf = (node) => {
  const values = "const" in node ? [node.const] : node.enum;
  if (!Array.isArray(values)) return;
  const pure = Object.keys(node).every(
    (key) => literalKeys.has(key) || annotationKeys.has(key),
  );
  if (!pure || ("const" in node && "enum" in node)) return;
  return typeAdmits(node, values)
    ? values.map((value) => JSON.stringify(value))
    : undefined;
};

/** The values a literal set admits: a const, an enum or a union of them. @param {unknown} node @returns {ReadonlyArray<string> | undefined} */
const literalsOf = (node) => {
  if (!isObject(node)) return;
  if ("const" in node || "enum" in node) return ownLiteralsOf(node);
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

/** @param {ReadonlyArray<string>} items @returns {ReadonlyMap<string, number>} */
const countsOf = (items) =>
  items.reduce(
    (counts, item) => counts.set(item, (counts.get(item) ?? 0) + 1),
    /** @type {Map<string, number>} */ (new Map()),
  );

/** @param {ReadonlyArray<unknown>} items @param {ReadonlyArray<unknown>} others */
const leftOver = (items, others) => {
  const counts = new Map(countsOf(others.map(textOf)));
  return items.filter((item) => {
    const count = counts.get(textOf(item)) ?? 0;
    counts.set(textOf(item), count - 1);
    return count <= 0;
  });
};

/**
 * Union members compared as a multiset: what each side has beyond the
 * other, one occurrence per match. A member both sides list, but not as
 * often, counts apart, since its count alone changed.
 * @param {ReadonlyArray<unknown>} before @param {ReadonlyArray<unknown>} after
 */
const unmatched = (before, after) => {
  const old = new Set(before.map(textOf));
  const next = new Set(after.map(textOf));
  const extraBefore = leftOver(before, after);
  const extraAfter = leftOver(after, before);
  return {
    recounted: [
      ...new Set(
        [...extraBefore, ...extraAfter]
          .map(textOf)
          .filter((text) => old.has(text) && next.has(text)),
      ),
    ],
    unique: {
      after: extraAfter.filter((member) => !old.has(textOf(member))),
      before: extraBefore.filter((member) => !next.has(textOf(member))),
    },
  };
};

/** @param {ReadonlyArray<unknown>} before @param {ReadonlyArray<unknown>} after @param {string} path @returns {Findings} */
const compareUnion = (before, after, path) => {
  const { recounted, unique } = unmatched(before, after);
  const { added, dropped, pairs } = pairMembers(unique.before, unique.after);
  return [
    ...recounted.map((text) =>
      breaks(`${path}: changes how often it lists the union member ${text}`),
    ),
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

/**
 * Fields that `after` adds. An optional one is additive where `before`
 * admitted no other key; elsewhere a value it took may now fail.
 * @param {JsonObject} before @param {JsonObject} after @param {string} path @returns {Findings}
 */
const compareAdded = (before, after, path) => {
  const old = isObject(before.properties) ? before.properties : {};
  const next = isObject(after.properties) ? after.properties : {};
  const isRequired = new Set(listOf(after.required));
  const added = Object.keys(next).filter((key) => !(key in old));
  const optional = added.filter((key) => !isRequired.has(key));
  const closed = before.additionalProperties === false;
  return {
    additive: closed
      ? optional.map((key) => `${path}: adds the optional field ${key}`)
      : [],
    breaking: [
      ...(closed ? [] : optional).map(
        (key) =>
          `${path}: adds the optional field ${key} to an object that admitted any other key`,
      ),
      ...added
        .filter((key) => isRequired.has(key))
        .map((key) => `${path}: adds the required field ${key}`),
    ],
  };
};

/** @param {JsonObject} before @param {JsonObject} after @param {string} path @returns {Findings} */
const compareFields = (before, after, path) => {
  const old = isObject(before.properties) ? before.properties : {};
  const next = isObject(after.properties) ? after.properties : {};
  const wasRequired = new Set(listOf(before.required));
  const isRequired = new Set(listOf(after.required));
  const kept = Object.keys(old).filter((key) => key in next);
  return [
    ...kept.map((key) => compareSchemas(old[key], next[key], `${path}.${key}`)),
    compareAdded(before, after, path),
    {
      additive: [],
      breaking: [
        ...Object.keys(old)
          .filter((key) => !(key in next))
          .map((key) => `${path}: removes the field ${key}`),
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
    .map((key) => {
      if (key === opaqueKey)
        return compareOpaque(before[key], after[key], path);
      return schemaKeys.has(key) &&
        isObject(before[key]) &&
        isObject(after[key])
        ? compareSchemas(before[key], after[key], `${path}.${key}`)
        : breaks(`${path}: ${key} changes`);
    })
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
 * Absent, or a non-empty list of strings: what `--write` writes.
 * @param {unknown} value
 */
const isLabelList = (value) =>
  value === undefined ||
  (Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === "string"));

/**
 * The labels of the constraints JSON Schema cannot express on one node that
 * both schemas have, counted: fewer of one breaks, and so does another.
 * A label on a new node arrives with its field or member.
 * @param {unknown} before @param {unknown} after @param {string} path @returns {Findings}
 */
const compareOpaque = (before, after, path) => {
  const items = listOf(after);
  const old = countsOf(listOf(before).map(String));
  const next = countsOf(items.map(String));
  /** @param {string} item */
  const change = (item) => (next.get(item) ?? 0) - (old.get(item) ?? 0);
  const labels = [...new Set([...old.keys(), ...next.keys()])].toSorted();
  return {
    additive: [],
    breaking: [
      ...(isLabelList(before) &&
      isLabelList(after) &&
      same(items, items.map(String).toSorted())
        ? []
        : [`${path}: ${opaqueKey} is not a sorted list of labels`]),
      ...labels
        .filter((item) => change(item) < 0)
        .map(
          (item) => `${path}: drops or changes the opaque constraint ${item}`,
        ),
      ...labels
        .filter((item) => change(item) > 0)
        .map((item) => `${path}: adds the opaque constraint ${item}`),
    ],
  };
};

/**
 * The difference of one role. The SDK decodes outputs and errors strictly
 * (excess properties, unknown literals and members fail), so there any
 * structural change breaks; an input may admit more.
 * @param {JsonObject} before @param {JsonObject} after @param {Readonly<{ label: string; role: Role }>} target @returns {Findings}
 */
const compareRole = (before, after, { label, role }) => {
  const found = compareSchemas(before, after, label);
  if (found.additive.length + found.breaking.length === 0)
    return { additive: [`${label}: changes annotations only`], breaking: [] };
  if (role === "input") return found;
  return {
    additive: [],
    breaking: [
      ...found.breaking,
      ...found.additive.map(
        (finding) => `${finding}, which a strict ${role} decoder refuses`,
      ),
    ],
  };
};

/** @param {ReadonlyArray<JsonObject>} roots @returns {ReadonlyMap<string, number>} */
const countSubtrees = (roots) => {
  /** @type {Map<string, number>} */
  const counts = new Map();
  /** @param {unknown} node */
  const count = (node) => {
    if (!isObject(node) && !Array.isArray(node)) return;
    const text = JSON.stringify(node);
    counts.set(text, (counts.get(text) ?? 0) + 1);
    Object.values(node).forEach(count);
  };
  roots.forEach(count);
  return counts;
};

/** @param {unknown} node */
const shortKeyOf = (node) =>
  digestOf(node).slice(
    "sha256:".length,
    "sha256:".length + shortReferenceLength,
  );

/** @param {ReadonlyMap<string, number>} counts @param {string} text */
const isRepeated = (counts, text) =>
  text.length > sharedSubtreeLength && (counts.get(text) ?? 0) > 1;

/**
 * Each schema under its digest, a repeated subtree once behind a `$ref`
 * named by the start of its own digest.
 * @param {ReadonlyMap<string, JsonObject>} roots
 */
const shareSubtrees = (roots) => {
  const counts = countSubtrees([...roots.values()]);
  /** @type {Record<string, unknown>} */
  const schemas = {};
  /** @type {Map<string, string>} */
  const texts = new Map();
  /** @param {unknown} node @param {boolean} root @returns {unknown} */
  const share = (node, root) => {
    if (!isObject(node) && !Array.isArray(node)) return node;
    const text = JSON.stringify(node);
    if (!root && isRepeated(counts, text)) {
      const key = shortKeyOf(node);
      if ((texts.get(key) ?? text) !== text)
        throw new Error(`two shared subtrees start with the digest ${key}`);
      if (!texts.has(key)) {
        texts.set(key, text);
        schemas[key] = share(node, true);
      }
      return { $ref: `${schemaReference}${key}` };
    }
    if (Array.isArray(node)) return node.map((item) => share(item, false));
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

/** @param {Shard} shard @param {string} name */
const checkHeader = (shard, name) => {
  if (shard.schemaVersion !== CATALOG_LOCK_SCHEMA_VERSION)
    throw new Error(
      `${name}: schemaVersion is not ${CATALOG_LOCK_SCHEMA_VERSION}; run --write`,
    );
  shard.operations
    .filter(({ since }) => !sincePattern.test(since))
    .forEach(({ id }) => {
      throw new Error(`${name}: ${id} names no protocol version as since`);
    });
};

/**
 * Expands a stored schema's `$ref`s, and records each stored key it reads.
 * @param {Shard} shard
 */
const expanderOf = (shard) => {
  /** @type {Set<string>} */
  const reached = new Set();
  /** @param {string} key */
  const stored = (key) => {
    reached.add(key);
    return shard.schemas[key];
  };
  /** @param {unknown} node @returns {unknown} */
  const expand = (node) => {
    if (Array.isArray(node)) return node.map(expand);
    if (!isObject(node)) return node;
    if (typeof node.$ref === "string" && node.$ref.startsWith(schemaReference))
      return expand(stored(node.$ref.slice(schemaReference.length)));
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [key, expand(value)]),
    );
  };
  return {
    expand: (/** @type {string} */ key) => expand(stored(key)),
    reached,
  };
};

/**
 * Every locked schema, expanded and checked against its digest, so a hand
 * edit fails instead of passing.
 * @param {Shard} shard @returns {ReadonlyMap<string, JsonObject>}
 */
const expandShard = (shard) => {
  const name = `${shard.domain}${lockSuffix}`;
  checkHeader(shard, name);
  const { expand, reached } = expanderOf(shard);
  const digests = new Set(
    shard.operations.flatMap((entry) => roles.map((role) => entry[role])),
  );
  const schemas = new Map(
    [...digests].map((digest) => {
      const schema = expand(digest);
      if (!isObject(schema) || digestOf(schema) !== digest)
        throw new Error(
          `${name}: the schema stored for ${digest} does not match its digest; run --write`,
        );
      return [digest, schema];
    }),
  );
  const orphans = Object.keys(shard.schemas).filter((key) => !reached.has(key));
  if (orphans.length > 0)
    throw new Error(
      `${name}: no operation reaches the stored schema ${orphans.join(", ")}; run --write`,
    );
  return schemas;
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
        : compareRole(schemas.get(entry[role]) ?? {}, schema, {
            label: `${operation.id} ${role}`,
            role,
          });
    }),
  ].reduce(merge, none);
};

/**
 * The current catalog against the lock.
 * @param {ReadonlyArray<Shard>} shards @param {ReadonlyArray<CatalogOperation>} catalog @returns {Findings}
 */
export const checkCatalog = (shards, catalog) => {
  /** @type {ReadonlyArray<readonly [string, Locked]>} */
  const entries = shards.flatMap((shard) => {
    const schemas = expandShard(shard);
    return shard.operations.map(
      (entry) =>
        /** @type {const} */ ([
          entry.id,
          { domain: shard.domain, entry, schemas },
        ]),
    );
  });
  const locked = new Map(entries);
  const counts = countsOf(entries.map(([id]) => id));
  const duplicated = [...counts]
    .filter(([, count]) => count > 1)
    .map(([id, count]) => `${id}: ${String(count)} shards lock it`);
  const current = new Set(catalog.map(({ id }) => id));
  const removed = [...locked.keys()]
    .filter((id) => !current.has(id))
    .map((id) => `${id}: removes the operation`);
  return catalog
    .map((operation) => compareOperation(operation, locked.get(operation.id)))
    .reduce(merge, { additive: [], breaking: [...duplicated, ...removed] });
};

/** `--check` exits 1 on any breaking change. @param {Findings} findings @returns {0 | 1} */
export const exitCodeOf = ({ breaking }) => (breaking.length > 0 ? 1 : 0);

/**
 * A shard as text: its operations pretty-printed to diff, each stored
 * schema on one line, so the file stays small.
 * @param {Shard} shard
 */
const shardText = ({ domain, operations, schemas, schemaVersion }) => {
  const indented = JSON.stringify(operations, undefined, 2).replaceAll(
    "\n",
    "\n  ",
  );
  const stored = Object.entries(schemas).map(
    ([key, schema]) => `    ${JSON.stringify(key)}: ${JSON.stringify(schema)}`,
  );
  return [
    "{",
    `  "domain": ${JSON.stringify(domain)},`,
    `  "operations": ${indented},`,
    `  "schemaVersion": ${JSON.stringify(schemaVersion)},`,
    `  "schemas": {`,
    stored.join(",\n"),
    "  }",
    "}",
    "",
  ].join("\n");
};

/** @param {string} text */
const textDigestOf = (text) =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** Code-unit order, which no locale changes. @param {string} left @param {string} right */
const inOrder = (left, right) => Number(left > right) - Number(left < right);

/**
 * Where each domain's lock file goes: the sorted domains fill `shard-01`,
 * `shard-02` and so on, `shardCapacity` to a folder, so the same registry
 * always gets the same paths.
 * @param {ReadonlyArray<string>} domains @returns {(domain: string) => string}
 */
export const placementOf = (domains) => {
  const sorted = domains.toSorted(inOrder);
  return (domain) => {
    const shard = Math.floor(sorted.indexOf(domain) / shardCapacity) + 1;
    return `shard-${String(shard).padStart(2, "0")}/${domain}${lockSuffix}`;
  };
};

/**
 * The lock files of some shards, and the manifest that names each with the
 * digest of its text.
 * @param {ReadonlyArray<Shard>} shards @returns {Lock}
 */
export const serializeLock = (shards) => {
  const placed = placementOf(shards.map(({ domain }) => domain));
  const files = shards
    .map((shard) => ({
      name: placed(shard.domain),
      text: shardText(shard),
    }))
    .toSorted((left, right) => inOrder(left.name, right.name));
  const manifest = {
    schemaVersion: CATALOG_LOCK_SCHEMA_VERSION,
    shards: Object.fromEntries(
      files.map(({ name, text }) => [name, textDigestOf(text)]),
    ),
  };
  return { files, manifest: `${JSON.stringify(manifest, undefined, 2)}\n` };
};

/**
 * Every lock file under the directory, in any folder, as a `/` path, so a
 * file the manifest does not vouch for fails wherever it sits.
 * @param {string} directory @returns {ReadonlyArray<string>}
 */
const lockNamesOf = (directory) =>
  existsSync(directory)
    ? readdirSync(directory, { encoding: "utf8", recursive: true })
        .map((name) => name.split(sep).join("/"))
        .filter((name) => name.endsWith(lockSuffix))
        .toSorted(inOrder)
    : [];

/** @param {string} directory @returns {Lock} */
export const readLock = (directory) => ({
  files: lockNamesOf(directory).map((name) => ({
    name,
    text: readFileSync(join(directory, name), "utf8"),
  })),
  manifest: existsSync(join(directory, manifestName))
    ? readFileSync(join(directory, manifestName), "utf8")
    : undefined,
});

/** @param {string} directory @param {Lock} lock */
const writeLock = (directory, { files, manifest }) => {
  mkdirSync(directory, { recursive: true });
  const names = new Set(files.map(({ name }) => name));
  lockNamesOf(directory)
    .filter((name) => !names.has(name))
    .forEach((name) => {
      rmSync(join(directory, name));
    });
  readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(directory, entry.name))
    .filter((folder) => readdirSync(folder).length === 0)
    .forEach((folder) => {
      rmdirSync(folder);
    });
  files.forEach(({ name, text }) => {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), text);
  });
  writeFileSync(join(directory, manifestName), manifest ?? "");
};

/** @param {string | undefined} text @returns {Readonly<Record<string, unknown>>} */
const manifestShards = (text) => {
  if (text === undefined)
    throw new Error(`${manifestName} is missing; run --write`);
  /** @type {unknown} */
  const manifest = JSON.parse(text);
  if (
    !isObject(manifest) ||
    manifest.schemaVersion !== CATALOG_LOCK_SCHEMA_VERSION ||
    !isObject(manifest.shards)
  )
    throw new Error(
      `${manifestName} is not a ${CATALOG_LOCK_SCHEMA_VERSION} manifest; run --write`,
    );
  if (Object.keys(manifest.shards).length === 0)
    throw new Error(`${manifestName} lists no shard; run --write`);
  return manifest.shards;
};

/**
 * Why the check refuses one lock file: the manifest does not name it or
 * records another digest, or it holds a domain other than its name.
 * @param {LockFile} file @param {Readonly<Record<string, unknown>>} expected @returns {Readonly<{ problems: ReadonlyArray<string>; shard?: Shard }>}
 */
const readShard = ({ name, text }, expected) => {
  if (!(name in expected))
    return { problems: [`${name}: ${manifestName} does not list it`] };
  if (expected[name] !== textDigestOf(text))
    return {
      problems: [
        `${name}: its text does not match the digest ${manifestName} records; run --write`,
      ],
    };
  const shard = /** @type {Shard} */ (JSON.parse(text));
  const domain = posix.basename(name, lockSuffix);
  return {
    problems: [
      ...(shard.domain === domain
        ? []
        : [`${name}: it holds the domain ${shard.domain}`]),
      ...(listOf(shard.operations).length > 0
        ? []
        : [`${name}: it locks no operation`]),
    ],
    shard,
  };
};

/**
 * The shards the manifest vouches for, and why the others fail: a listed
 * file that no longer exists, an unlisted or empty one, one whose text or
 * domain does not match.
 * @param {Lock} lock @returns {Readonly<{ problems: ReadonlyArray<string>; shards: ReadonlyArray<Shard> }>}
 */
export const shardsOf = ({ files, manifest }) => {
  const expected = manifestShards(manifest);
  const present = new Set(files.map(({ name }) => name));
  const read = files.map((file) => readShard(file, expected));
  return {
    problems: [
      ...Object.keys(expected)
        .filter((name) => !present.has(name))
        .map((name) => `${name}: ${manifestName} lists it, but it is gone`),
      ...read.flatMap(({ problems }) => problems),
    ],
    shards: read.flatMap(({ problems, shard }) =>
      problems.length === 0 && shard !== undefined ? [shard] : [],
    ),
  };
};

/**
 * The current catalog against the lock files: every lock problem breaks.
 * @param {Lock} lock @param {ReadonlyArray<CatalogOperation>} catalog @returns {Findings}
 */
export const checkLock = (lock, catalog) => {
  const { problems, shards } = shardsOf(lock);
  return merge(
    { additive: [], breaking: [...problems] },
    checkCatalog(shards, catalog),
  );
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

/**
 * Rewrites the lock. An entry keeps the version it entered under, from any
 * shard the manifest vouches for.
 * @param {ReadonlyArray<CatalogOperation>} catalog @param {Lock} lock @param {string} version
 */
const write = (catalog, lock, version) => {
  const shards = lock.manifest === undefined ? [] : shardsOf(lock).shards;
  const previous = new Map(
    shards.flatMap(({ operations }) =>
      operations.map((entry) => [entry.id, entry]),
    ),
  );
  writeLock(
    catalogDirectory,
    serializeLock(buildShards(catalog, previous, version)),
  );
  console.info(
    `catalog lock: wrote ${String(catalog.length)} operations to packages/protocol/catalog`,
  );
};

/** @param {ReadonlyArray<CatalogOperation>} catalog @param {Lock} lock @returns {0 | 1} */
const check = (catalog, lock) => {
  const findings = checkLock(lock, catalog);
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
  const lock = readLock(catalogDirectory);
  if (mode !== "--write") return check(catalog, lock);
  write(catalog, lock, version);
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

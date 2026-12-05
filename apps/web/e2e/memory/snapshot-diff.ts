/**
 * TEST INFRASTRUCTURE. Compares two V8 heap snapshots by constructor: the
 * count and the self size of each kind of object, and lists the kinds that
 * grew the most from the first to the second. A kind that grows by about the
 * same count each cycle names the leaking object.
 *
 *   node apps/web/e2e/memory/snapshot-diff.ts first.heapsnapshot last.heapsnapshot [--top 30]
 */
import { readFileSync } from "node:fs";
import process from "node:process";

type Tally = { count: number; size: number };

/** The field `key` of a JSON object, or nothing. */
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && key in value
    ? Reflect.get(value, key)
    : undefined;

const numbersOf = (value: unknown): readonly number[] =>
  Array.isArray(value)
    ? value.filter((item): item is number => typeof item === "number")
    : [];

const stringsOf = (value: unknown): readonly string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

/** The parts of a snapshot the tally reads: the flat node array, its layout and the string table. */
const layoutOf = (path: string) => {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const meta = fieldOf(fieldOf(parsed, "snapshot"), "meta");
  const fields = stringsOf(fieldOf(meta, "node_fields"));
  const types = fieldOf(meta, "node_types");
  return {
    fields,
    nodes: numbersOf(fieldOf(parsed, "nodes")),
    strings: stringsOf(fieldOf(parsed, "strings")),
    types: stringsOf(Array.isArray(types) ? types[0] : undefined),
  };
};

/** Count and self size by `<type> <name>`, over every node of the snapshot. */
const tallyOf = (path: string): Map<string, Tally> => {
  const { fields, nodes, strings, types } = layoutOf(path);
  const width = fields.length;
  const typeAt = fields.indexOf("type");
  const nameAt = fields.indexOf("name");
  const sizeAt = fields.indexOf("self_size");
  return Array.from(
    { length: Math.floor(nodes.length / width) },
    (_, row) => row * width,
  ).reduce((tally, start) => {
    const type = types[nodes[start + typeAt] ?? 0] ?? "?";
    const rawName = strings[nodes[start + nameAt] ?? 0] ?? "";
    const key = `${type} ${type === "string" ? "(string)" : rawName.slice(0, 80)}`;
    const entry = tally.get(key) ?? { count: 0, size: 0 };
    tally.set(key, {
      count: entry.count + 1,
      size: entry.size + (nodes[start + sizeAt] ?? 0),
    });
    return tally;
  }, new Map<string, Tally>());
};

const [first, last] = process.argv.slice(2);
if (first === undefined || last === undefined)
  throw new Error("Usage: snapshot-diff.ts <first> <last> [--top n]");
const topAt = process.argv.indexOf("--top");
const top = topAt === -1 ? 30 : Number(process.argv[topAt + 1]);
const before = tallyOf(first);
const after = tallyOf(last);
const total = (tally: Map<string, Tally>) =>
  Math.round(
    [...tally.values()].reduce((sum, { size }) => sum + size, 0) / 1024,
  );
console.info(
  `total self size: ${String(total(before))} KiB -> ${String(total(after))} KiB`,
);
[...after]
  .map(([key, { count, size }]) => {
    const was = before.get(key) ?? { count: 0, size: 0 };
    return {
      countDelta: count - was.count,
      key,
      kiBDelta: Math.round((size - was.size) / 1024),
    };
  })
  .filter(({ countDelta, kiBDelta }) => countDelta > 0 || kiBDelta > 0)
  .sort((one, other) => other.kiBDelta - one.kiBDelta)
  .slice(0, top)
  .forEach(({ countDelta, key, kiBDelta }) => {
    console.info(
      `${String(kiBDelta).padStart(8)} KiB ${String(countDelta).padStart(8)} objects  ${key}`,
    );
  });

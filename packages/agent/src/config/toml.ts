import { Option } from "effect";
import * as Schema from "effect/Schema";

/** One thing wrong in the text, on a 1-based line. */
export type LineProblem = {
  readonly line: number;
  readonly message: string;
};

/** The line where a table or a key starts. */
export type TomlEntry = {
  readonly kind: "key" | "table";
  readonly line: number;
};

export type TomlDocument = {
  /** Every table and key by dotted path (`agent.model`), with its line. */
  readonly entries: ReadonlyMap<string, TomlEntry>;
  readonly problems: readonly LineProblem[];
  /** The root keys, and one record per table. */
  readonly value: Readonly<Record<string, unknown>>;
};

type Statement =
  | undefined
  | {
      readonly key: string;
      readonly kind: "assignment";
      /** `undefined` when the value is not one the reader supports. */
      readonly value: unknown;
    }
  | { readonly kind: "invalid" }
  | { readonly kind: "table"; readonly name: string };

const tablePattern = /^\[([A-Za-z0-9_-]+)\]\s*(?:#.*)?$/u;
const assignmentPattern = /^([A-Za-z0-9_-]+)\s*=(.*)$/u;
const stringPattern = /^("(?:\\.|[^"\\])*")\s*(?:#.*)?$/u;
const wordPattern = /^([^\s#]+)\s*(?:#.*)?$/u;
const numberPattern = /^[+-]?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,15})?$/u;

const decodeString = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.String),
);

const UNSUPPORTED_VALUE =
  'the value must be a "double-quoted string", a number, true or false';

/** A basic string, a decimal number or a boolean; `undefined` for any other TOML value. */
const readValue = (text: string): unknown => {
  const quoted = stringPattern.exec(text)?.[1];
  if (quoted !== undefined) return Option.getOrUndefined(decodeString(quoted));
  const word = wordPattern.exec(text)?.[1];
  if (word === "true") return true;
  if (word === "false") return false;
  return word !== undefined && numberPattern.test(word)
    ? Number(word)
    : undefined;
};

const readStatement = (raw: string): Statement => {
  const content = raw.trim();
  if (content === "" || content.startsWith("#")) return undefined;
  const name = tablePattern.exec(content)?.[1];
  if (name !== undefined) return { kind: "table", name };
  const assignment = assignmentPattern.exec(content);
  return assignment === null
    ? { kind: "invalid" }
    : {
        key: assignment[1] ?? "",
        kind: "assignment",
        value: readValue((assignment[2] ?? "").trimStart()),
      };
};

/** Reads the lines of one text, and records where each table and key starts. */
class TomlReader {
  readonly entries = new Map<string, TomlEntry>();
  readonly problems: LineProblem[] = [];
  readonly rootKeys = new Map<string, unknown>();
  readonly tables = new Map<string, Map<string, unknown>>();
  private keys = this.rootKeys;
  private prefix = "";

  read(line: number, statement: Statement): void {
    if (statement === undefined) return;
    if (statement.kind === "invalid") {
      this.problems.push({
        line,
        message: "expected a [table] header or key = value",
      });
    } else if (statement.kind === "table") {
      this.keys = new Map();
      this.prefix = `${statement.name}.`;
      if (this.claim(statement.name, { kind: "table", line })) {
        this.tables.set(statement.name, this.keys);
      }
    } else {
      this.assign(line, statement.key, statement.value);
    }
  }

  private assign(line: number, key: string, value: unknown): void {
    const path = `${this.prefix}${key}`;
    if (value === undefined) {
      this.problems.push({ line, message: `${path}: ${UNSUPPORTED_VALUE}` });
    } else if (this.claim(path, { kind: "key", line })) {
      this.keys.set(key, value);
    }
  }

  /** False, with a problem, when the path already exists in the text. */
  private claim(path: string, entry: TomlEntry): boolean {
    const first = this.entries.get(path);
    if (first === undefined) {
      this.entries.set(path, entry);
      return true;
    }
    this.problems.push({
      line: entry.line,
      message: `${path}: defined twice, first on line ${String(first.line)}`,
    });
    return false;
  }
}

/**
 * Reads the part of TOML that `config.toml` uses: `[table]` headers,
 * `key = value` with a basic string, an integer or decimal number, or a
 * boolean, and comments.
 * Anything else is a problem on its line; the reader never throws.
 */
export const readToml = (text: string): TomlDocument => {
  const reader = new TomlReader();
  text.split(/\r?\n/u).forEach((raw, index) => {
    reader.read(index + 1, readStatement(raw));
  });
  return {
    entries: reader.entries,
    problems: reader.problems,
    value: Object.fromEntries([
      ...reader.rootKeys,
      ...[...reader.tables].map(([name, keys]) => [
        name,
        Object.fromEntries(keys),
      ]),
    ]),
  };
};

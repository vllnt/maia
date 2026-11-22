import { Data } from "effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import {
  type MaiaConfig,
  maiaConfigSchema,
  type NodeSettings,
  nodeSettingsSchema,
  STRICT_DECODING,
} from "./schema.js";
import { type LineProblem, readToml, type TomlDocument } from "./toml.js";

/**
 * A `config.toml` the schema refuses. Each problem names the key as
 * `table.key`, what it expected and its line; `message` lists them as
 * `file:line: table.key: expected ...`, one per line. Values are never quoted.
 */
export class MaiaConfigError extends Data.TaggedError("MaiaConfigError")<{
  readonly file: string;
  readonly message: string;
  readonly problems: readonly LineProblem[];
}> {}

const decodeConfig = Schema.decodeUnknownResult(
  maiaConfigSchema,
  STRICT_DECODING,
);

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) =>
    issue._tag === "UnexpectedKey"
      ? "unknown setting"
      : SchemaIssue.defaultLeafHook(issue),
});

/** Every problem the decoder lists, the first of each key: a value that breaks two checks of one key is one problem. */
const keyProblems = (issue: SchemaIssue.Issue) => {
  const seen = new Set<string>();
  return formatIssue(issue).issues.flatMap(({ message, path = [] }) => {
    const dotted = path
      .map((segment) =>
        String(typeof segment === "object" ? segment.key : segment),
      )
      .join(".");
    if (seen.has(dotted)) return [];
    seen.add(dotted);
    return [{ dotted, message }];
  });
};

const schemaProblems = (
  document: TomlDocument,
  issue: SchemaIssue.Issue,
): readonly LineProblem[] =>
  keyProblems(issue).map(({ dotted, message }) => ({
    line: document.entries.get(dotted)?.line ?? 1,
    message: `${dotted}: ${message}`,
  }));

const fail = (file: string, problems: readonly LineProblem[]) => {
  const sorted = problems.toSorted((left, right) => left.line - right.line);
  return new MaiaConfigError({
    file,
    message: sorted
      .map(({ line, message }) => `${file}:${String(line)}: ${message}`)
      .join("\n"),
    problems: sorted,
  });
};

/**
 * Decodes the text of a `config.toml` with `maiaConfigSchema`, defaults
 * filled in. An empty text is a valid file. It throws `MaiaConfigError`,
 * listing every syntax problem, unknown table or key, wrong type and value out
 * of range. `file` names the file in each message.
 */
export const parseMaiaConfig = (input: {
  readonly file: string;
  readonly text: string;
}): MaiaConfig => {
  const document = readToml(input.text);
  // A line the reader skipped leaves its key to a default, so the decoding of
  // what it did read adds no false problem.
  const decoded = decodeConfig(document.value);
  const problems = [
    ...document.problems,
    ...(Result.isFailure(decoded)
      ? schemaProblems(document, decoded.failure.issue)
      : []),
  ];
  if (Result.isSuccess(decoded) && problems.length === 0) {
    return decoded.success;
  }
  throw fail(input.file, problems);
};

const decodeNodeSettings = Schema.decodeUnknownResult(
  nodeSettingsSchema,
  STRICT_DECODING,
);

export type NodeSettingsCheck =
  | {
      readonly problems: readonly {
        readonly key: keyof NodeSettings;
        readonly message: string;
      }[];
      readonly settings?: undefined;
    }
  | { readonly problems?: undefined; readonly settings: NodeSettings };

/**
 * Checks a `[node]` value that did not come from the file, such as a
 * deprecated variable's reading, against the same schema. A refusal lists one
 * entry per key, in the schema's wording, and never the value.
 */
export const checkNodeSettings = (candidate: unknown): NodeSettingsCheck => {
  const decoded = decodeNodeSettings(candidate);
  return Result.isSuccess(decoded)
    ? { settings: decoded.success }
    : {
        problems: keyProblems(decoded.failure.issue).map(
          ({ dotted, message }) => ({
            key: dotted as keyof NodeSettings,
            message,
          }),
        ),
      };
};

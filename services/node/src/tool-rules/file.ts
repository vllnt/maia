import { join } from "node:path";

import {
  TOOL_RULES_PATH,
  type ToolRule,
  toolRulesFileSchema,
} from "@maiaos/protocol";
import { Effect, Option, Schema, SchemaIssue } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { pathKind, readRegularFile } from "../session/worktree/files/index.js";

const MAXIMUM_BYTES = 16 * 1024;

const invalid = (detail: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The Project's ${TOOL_RULES_PATH} is invalid: ${detail}`,
  );

/** Key paths alone: the formatter never reads an input value. */
const issuePaths = SchemaIssue.makeFormatterStandardSchemaV1({
  checkHook: () => "",
  leafHook: () => "",
});

type PathSegment = PropertyKey | { readonly key: PropertyKey };

const segmentKey = (segment: PathSegment | undefined) =>
  typeof segment === "object" ? segment.key : segment;

/** `rule 3's 'prefix'`, `'schemaVersion'`: the key a person fixes, never its value. */
const keyOf = (path: readonly PathSegment[] | undefined): string => {
  const [first, index, key] = (path ?? []).map(segmentKey);
  if (first === "rules" && typeof index === "number")
    return key === undefined
      ? `rule ${String(index + 1)}`
      : `rule ${String(index + 1)}'s '${String(key)}'`;
  return first === undefined ? "the top level" : `'${String(first)}'`;
};

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

const decodeRules = (
  text: string,
): Effect.Effect<readonly ToolRule[], NodeRuntimeError> =>
  Effect.gen(function* () {
    const json = yield* decodeJson(text).pipe(
      Effect.mapError(() => invalid("it is not JSON.")),
    );
    const parsed = toolRulesFileSchema.safeParse(json);
    if (parsed.success) return parsed.data.rules;
    const [issue] = Schema.isSchemaError(parsed.error)
      ? issuePaths(parsed.error.issue).issues
      : [];
    return yield* Effect.fail(
      invalid(
        `check ${keyOf(issue?.path)}; it takes schemaVersion 1 and a 'rules' list of allow, ask or deny rules.`,
      ),
    );
  });

/**
 * The rules in a canonical checkout's `.maia/tool-rules.json`, read without
 * following a link; none when there is no file.
 */
export const readToolRulesFile = Effect.fn("ToolRules.readFile")(function* (
  canonicalRoot: string,
): Effect.fn.Return<readonly ToolRule[] | undefined, NodeRuntimeError> {
  const directory = join(canonicalRoot, ".maia");
  const kind = yield* pathKind(directory);
  if (kind === "missing") return undefined;
  if (kind !== "directory")
    return yield* Effect.fail(invalid(".maia is not a directory."));
  const bytes = yield* readRegularFile(
    join(directory, "tool-rules.json"),
    MAXIMUM_BYTES,
  ).pipe(
    Effect.mapError(() =>
      invalid("it must be a regular file of up to 16 KiB, not a link."),
    ),
  );
  if (Option.isNone(bytes)) return undefined;
  const text = yield* Effect.try({
    catch: () => invalid("it is not UTF-8 text."),
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes.value),
  });
  return yield* decodeRules(text);
});

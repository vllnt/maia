import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import type {
  RuntimeSchema,
  RuntimeSchemaFailure,
  RuntimeSchemaSuccess,
} from "./runtime-schema.js";

const strictWireOptions = {
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
} as const;

/** A union whose discriminator ruled out every member it holds. */
const ruledOut = (issue: SchemaIssue.Issue): boolean =>
  issue._tag === "AnyOf" && issue.issues.length === 0;

/**
 * The issue without the union members the input's discriminator ruled out,
 * so a request names the rule its own operation broke, not every other
 * operation. A union that keeps no member drops out too.
 */
const withoutRuledOut = (issue: SchemaIssue.Issue): SchemaIssue.Issue => {
  if (issue._tag !== "AnyOf") return issue;
  const kept = issue.issues
    .map(withoutRuledOut)
    .filter((member) => !ruledOut(member));
  return kept.length === issue.issues.length &&
    kept.every((member, index) => member === issue.issues[index])
    ? issue
    : new SchemaIssue.AnyOf(issue.ast, kept);
};

/** The focused error; one that rules out everything keeps every member. */
const focused = (error: Schema.SchemaError): Schema.SchemaError => {
  const issue = withoutRuledOut(error.issue);
  return issue === error.issue || ruledOut(issue)
    ? error
    : new Schema.SchemaError(issue);
};

export const makeEffectRuntimeSchema = <
  TSchema extends Schema.ConstraintDecoder<unknown>,
>(
  schema: TSchema,
): RuntimeSchema<TSchema["Type"]> => {
  const decode = Schema.decodeUnknownResult(schema, strictWireOptions);
  const safeParse = (input: unknown) => Result.mapError(decode(input), focused);

  return {
    parse: (input) => Result.getOrThrowWith(safeParse(input), (error) => error),
    safeParse: (input) =>
      Result.match(safeParse(input), {
        onFailure: (error): RuntimeSchemaFailure => ({
          error,
          success: false,
        }),
        onSuccess: (data): RuntimeSchemaSuccess<TSchema["Type"]> => ({
          data,
          success: true,
        }),
      }),
  };
};

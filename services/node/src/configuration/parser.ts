import { maiaConfigDocumentSchema } from "@maiaos/protocol";
import { type JSONVisitor, parse, type ParseError, visit } from "jsonc-parser";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

const parserOptions = {
  allowEmptyContent: false,
  allowTrailingComma: true,
  disallowComments: false,
} as const;

const containsDuplicateProperty = (text: string): boolean => {
  const properties = new Set<string>();
  let duplicate = false;
  const onObjectProperty: NonNullable<JSONVisitor["onObjectProperty"]> = (
    ...parameters
  ) => {
    const property = parameters[0];
    const path = parameters[5];
    const identity = JSON.stringify([...path(), property]);
    if (properties.has(identity)) duplicate = true;
    properties.add(identity);
  };
  visit(text, { onObjectProperty }, parserOptions);
  return duplicate;
};

export const parseConfigurationDocument = (text: string) => {
  const errors: ParseError[] = [];
  const parsed = parse(text, errors, parserOptions) as unknown;
  if (errors.length > 0 || containsDuplicateProperty(text)) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration contains invalid or duplicate JSONC properties.",
    );
  }
  const result = maiaConfigDocumentSchema.safeParse(parsed);
  if (!result.success) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration does not match its declared schema.",
    );
  }
  return result.data;
};

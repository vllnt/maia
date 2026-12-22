import {
  type NodeApiHttpRequest,
  nodeApiHttpRequestSchema,
  servedProtocolVersion,
} from "@maiaos/protocol";
import { Effect, Schema, SchemaIssue } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../../../errors/index.js";

import { asCurrentProtocol } from "./executor.js";

export type ParsedRequest = NodeApiHttpRequest;

export const invalidFrame = (error: unknown) =>
  asNodeRuntimeError(
    error,
    "frame_invalid",
    "The Node API request does not match the protocol schema.",
  );

/** Reads the schema-authored explanation for the template check without request values. */
const formatTemplateIssue = SchemaIssue.makeFormatterStandardSchemaV1({
  checkHook: ({ filter }) =>
    typeof filter.annotations?.expected === "string"
      ? filter.annotations.expected
      : "",
  leafHook: () => "",
});

const invalidRequest = (error: unknown) => {
  const issue = Schema.isSchemaError(error)
    ? formatTemplateIssue(error.issue).issues.find(
        ({ message, path }) =>
          message !== "" && path?.join(".") === "payload.parameters.template",
      )
    : undefined;
  return issue === undefined
    ? invalidFrame(error)
    : makeNodeRuntimeError(
        "frame_invalid",
        `Expected the routine template to name ${issue.message}.`,
      );
};

const parseRequest = Effect.fn("NodeApiServer.parseRequest")(function* (
  body: unknown,
) {
  return yield* Effect.try({
    catch: invalidRequest,
    try: () => nodeApiHttpRequestSchema.parse(body),
  });
});

/** Parses a body the protocol window serves, and names the version its answer speaks. */
export const admitRequest = Effect.fn("NodeApiServer.admitRequest")(function* (
  body: unknown,
  supported: readonly string[] | undefined,
) {
  const served = servedProtocolVersion(body, supported);
  const request = yield* parseRequest(
    served === undefined ? body : asCurrentProtocol(body),
  );
  return { protocolVersion: served ?? request.protocolVersion, request };
});

/** A request the window admitted and the version its answer speaks. */
export type AdmittedRequest = Effect.Success<ReturnType<typeof admitRequest>>;

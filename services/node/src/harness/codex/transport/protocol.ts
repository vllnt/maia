import * as Schema from "effect/Schema";

const initializeResultSchema = Schema.Struct({
  codexHome: Schema.String.check(Schema.isLengthBetween(1, 4096)),
  platformFamily: Schema.String.check(Schema.isLengthBetween(1, 32)),
  platformOs: Schema.String.check(Schema.isLengthBetween(1, 32)),
  userAgent: Schema.String.check(Schema.isLengthBetween(1, 1024)),
});

const initializeResponseSchema = Schema.Struct({
  id: Schema.Literal(0),
  result: initializeResultSchema,
});

const accountReadResponseSchema = Schema.Struct({
  id: Schema.Literal(1),
  result: Schema.Struct({
    account: Schema.optional(Schema.NullOr(Schema.Unknown)),
    requiresOpenaiAuth: Schema.Boolean,
  }),
});

const decodeInitializeResponse = Schema.decodeUnknownSync(
  initializeResponseSchema,
  {
    errors: "all",
    onExcessProperty: "error",
  },
);
const decodeAccountReadResponse = Schema.decodeUnknownSync(
  accountReadResponseSchema,
  {
    errors: "all",
    onExcessProperty: "error",
  },
);

export type CodexInitializeResult = typeof initializeResultSchema.Type;

const codexExecutableVersionPattern =
  /^maia_node\/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(?:\s|$)/u;

export const parseCodexInitializeResponse = (
  value: unknown,
): CodexInitializeResult => decodeInitializeResponse(value).result;

export const requireCodexAccountReadResponse = (value: unknown): void => {
  decodeAccountReadResponse(value);
};

export const parseCodexExecutableVersion = (
  result: CodexInitializeResult,
): string | undefined =>
  codexExecutableVersionPattern.exec(result.userAgent)?.[1];

export const codexInitializeRequest = (version: string): string =>
  JSON.stringify({
    id: 0,
    method: "initialize",
    params: {
      clientInfo: {
        name: "maia_node",
        title: "Maia Node",
        version,
      },
    },
  });

export const codexPostInitializeRecords: readonly string[] = [
  JSON.stringify({ method: "initialized", params: {} }),
  JSON.stringify({
    id: 1,
    method: "account/read",
    params: { refreshToken: false },
  }),
];

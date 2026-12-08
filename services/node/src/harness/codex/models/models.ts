import {
  connectionModelDisplayNameSchema,
  connectionModelIdSchema,
  type ConnectionModelsListResult,
  connectionModelsListResultSchema,
  EXECUTOR_IDS,
  MAX_CONNECTION_MODELS,
  sessionEffortLevels,
} from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
type ModelCatalogueChannel = {
  readonly request: (input: {
    readonly method: string;
    readonly params: unknown;
  }) => Effect.Effect<unknown, NodeRuntimeError>;
};

/**
 * The app-server request for the models the account can pick, without the
 * ones Codex hides from its own picker. Codex 0.170.0 serves it; an older
 * Codex answers "method not found" and the read fails.
 */
export const CODEX_MODEL_LIST_REQUEST = {
  method: "model/list",
  params: { includeHidden: false, limit: MAX_CONNECTION_MODELS },
} as const;

const effortOptionSchema = Schema.Struct({ reasoningEffort: Schema.String });
const entrySchema = Schema.Struct({
  defaultReasoningEffort: Schema.optional(Schema.NullOr(Schema.String)),
  displayName: Schema.optional(Schema.NullOr(Schema.String)),
  hidden: Schema.optional(Schema.NullOr(Schema.Boolean)),
  id: Schema.String,
  isDefault: Schema.optional(Schema.Boolean),
  model: Schema.optional(Schema.NullOr(Schema.String)),
  supportedReasoningEfforts: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.Unknown)),
  ),
});
const decodeEffortOption = Schema.decodeUnknownOption(effortOptionSchema);
const listSchema = Schema.Struct({
  data: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeList = Schema.decodeUnknownOption(listSchema);
const decodeEntry = Schema.decodeUnknownOption(entrySchema);

/** Harness defaults outside the effort levels available in Maia. */
const NATIVE_ONLY_EFFORTS = new Set(["minimal", "none"]);

const decodeModelConfiguration = Schema.decodeUnknownOption(
  Schema.Struct({
    config: Schema.Struct({
      model: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  }),
);

/** The configured model can differ from the provider's advertised default. */
export const configuredCodexModel = (response: unknown): string | undefined =>
  Option.getOrUndefined(decodeModelConfiguration(response))?.config.model ??
  undefined;

/** Looks for a model's default in one page of the executor's catalogue. */
const nativeDefaultEffortPage = (response: unknown, model?: string) => {
  const page = Option.getOrUndefined(decodeList(response));
  const entry = page?.data
    .map((item) => Option.getOrUndefined(decodeEntry(item)))
    .find((item) =>
      model === undefined
        ? item?.isDefault === true
        : (item?.model ?? item?.id) === model,
    );
  const level = entry?.defaultReasoningEffort;
  return {
    effort:
      typeof level === "string" &&
      (isEffort(level) || NATIVE_ONLY_EFFORTS.has(level))
        ? level
        : undefined,
    nextCursor: page?.nextCursor || undefined,
  };
};

const findNativeDefault = (
  channel: ModelCatalogueChannel,
  model: string | undefined,
  seen: readonly (string | undefined)[],
): Effect.Effect<string | undefined, NodeRuntimeError> =>
  channel
    .request({
      ...CODEX_MODEL_LIST_REQUEST,
      params: {
        ...CODEX_MODEL_LIST_REQUEST.params,
        cursor: seen.at(-1),
        includeHidden: true,
      },
    })
    .pipe(
      Effect.flatMap((response) => {
        const { effort, nextCursor } = nativeDefaultEffortPage(response, model);
        return effort === undefined &&
          nextCursor !== undefined &&
          !seen.includes(nextCursor) &&
          seen.length < 32
          ? findNativeDefault(channel, model, [...seen, nextCursor])
          : Effect.succeed(effort);
      }),
    );

/** Reads the default from the account's catalogue, including hidden models. */
export const readCodexModelDefault = Effect.fn("Codex.readModelDefault")(
  function* (channel: ModelCatalogueChannel, model: string | undefined) {
    const effort = yield* findNativeDefault(channel, model, [undefined]);
    if (effort !== undefined) return effort;
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The executor did not list the model's default effort. Select an explicit effort.",
      ),
    );
  },
);

type Model = ConnectionModelsListResult["models"][number];
type Effort = NonNullable<Model["defaultEffort"]>;

/** The effort levels Maia passes to Codex (`SESSION_EFFORT_LEVELS`). */
const CODEX_EFFORTS = sessionEffortLevels(EXECUTOR_IDS.codex);
const isEffort = (value: string): value is Effort =>
  CODEX_EFFORTS.includes(value);

/**
 * The effort levels a Codex model takes, each once, among the ones Maia
 * passes, with the one it runs by default where Codex names one of them. A
 * model with unknown support keeps every level its executor defines.
 */
const effortsOf = (
  entry: Schema.Schema.Type<typeof entrySchema>,
): Pick<Model, "defaultEffort" | "efforts"> => {
  if (
    entry.supportedReasoningEfforts === undefined ||
    entry.supportedReasoningEfforts === null
  )
    return {};
  const levels = [
    ...new Set(
      entry.supportedReasoningEfforts.flatMap((option) => {
        const decoded = decodeEffortOption(option);
        return decoded._tag === "Some" &&
          isEffort(decoded.value.reasoningEffort)
          ? [decoded.value.reasoningEffort]
          : [];
      }),
    ),
  ];
  const fallback = entry.defaultReasoningEffort;
  const defaultEffort = levels.find((level) => level === fallback);
  return {
    ...(defaultEffort === undefined ? {} : { defaultEffort }),
    efforts: levels,
  };
};

/**
 * The model a Session names with `-c model=`: Codex's `model` slug, or the
 * entry's id where it gives none. Maia keeps a usable, visible, first-seen
 * one with its display name when the result schema accepts that name.
 */
const modelOf = (item: unknown, seen: Set<string>): Model | undefined => {
  const entry = decodeEntry(item);
  if (entry._tag === "None" || entry.value.hidden === true) return undefined;
  const id = entry.value.model ?? entry.value.id;
  if (seen.has(id) || !connectionModelIdSchema.safeParse(id).success)
    return undefined;
  seen.add(id);
  const name = entry.value.displayName;
  return {
    ...effortsOf(entry.value),
    ...(name !== undefined &&
    name !== null &&
    connectionModelDisplayNameSchema.safeParse(name).success
      ? { displayName: name }
      : {}),
    id,
  };
};

/**
 * Codex's `model/list` answer as a Connection's model list: the first page,
 * in Codex's order, with another page reported as `truncated`. An answer of
 * another shape lists no model and counts nothing.
 */
export const codexModelsFromResponse = (
  connectionId: string,
  response: unknown,
): ConnectionModelsListResult => {
  const list = decodeList(response);
  const data = list._tag === "Some" ? list.value.data : [];
  const seen = new Set<string>();
  const models = data.flatMap((item) => {
    const model = modelOf(item, seen);
    return model === undefined ? [] : [model];
  });
  const nextCursor = list._tag === "Some" ? list.value.nextCursor : undefined;
  return connectionModelsListResultSchema.parse({
    connectionId,
    format: "executor",
    method: "connection.models.list",
    models: models.slice(0, MAX_CONNECTION_MODELS),
    omitted: data.length - models.length,
    truncated:
      models.length > MAX_CONNECTION_MODELS ||
      (typeof nextCursor === "string" && nextCursor !== ""),
  });
};

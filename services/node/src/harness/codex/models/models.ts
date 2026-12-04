import {
  connectionModelDisplayNameSchema,
  connectionModelIdSchema,
  type ConnectionModelsListResult,
  connectionModelsListResultSchema,
  MAX_CONNECTION_MODELS,
} from "@maiaos/protocol";
import { Schema } from "effect";

/**
 * The app-server request for the models the account can pick, without the
 * ones Codex hides from its own picker. Codex 0.170.0 serves it; an older
 * Codex answers "method not found" and the read fails.
 */
export const CODEX_MODEL_LIST_REQUEST = {
  method: "model/list",
  params: { includeHidden: false, limit: MAX_CONNECTION_MODELS },
} as const;

const entrySchema = Schema.Struct({
  displayName: Schema.optional(Schema.NullOr(Schema.String)),
  hidden: Schema.optional(Schema.NullOr(Schema.Boolean)),
  id: Schema.String,
  model: Schema.optional(Schema.NullOr(Schema.String)),
});
const listSchema = Schema.Struct({
  data: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeList = Schema.decodeUnknownOption(listSchema);
const decodeEntry = Schema.decodeUnknownOption(entrySchema);

type Model = ConnectionModelsListResult["models"][number];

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
  return name !== undefined &&
    name !== null &&
    connectionModelDisplayNameSchema.safeParse(name).success
    ? { displayName: name, id }
    : { id };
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

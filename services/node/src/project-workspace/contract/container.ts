import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";

export type ContainerRequest = Extract<
  LocalNodeRequestPayload,
  { method: `container.${string}` }
>;
export type ContainerResult = Extract<
  LocalNodeSuccessResult,
  { method: `container.${string}` }
>;

export const isContainerRequest = (
  request: LocalNodeRequestPayload,
): request is ContainerRequest => request.method.startsWith("container.");
export const parseContainerRequest = (raw: unknown): ContainerRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isContainerRequest(value))
    throw new TypeError("Expected a container request.");
  return value;
};
export const parseContainerResult = (raw: unknown): ContainerResult => {
  const value = localNodeSuccessResultSchema.parse(raw);
  if (
    value.method === "container.list" ||
    value.method === "container.show" ||
    value.method === "container.index.list" ||
    value.method === "container.create.preview" ||
    value.method === "container.create.confirm" ||
    value.method === "container.rename.preview" ||
    value.method === "container.rename.confirm"
  )
    return value;
  throw new TypeError("Expected a container result.");
};

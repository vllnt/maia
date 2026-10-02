import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";

type Method =
  | "project.create.confirm"
  | "project.create.preview"
  | "project.rename.confirm"
  | "project.rename.preview";
export type ProjectMetadataRequest = Extract<
  LocalNodeRequestPayload,
  { method: Method }
>;
export type ProjectMetadataResult = Extract<
  LocalNodeSuccessResult,
  { method: Method }
>;
export const isProjectMetadataRequest = (
  request: LocalNodeRequestPayload,
): request is ProjectMetadataRequest =>
  request.method === "project.create.preview" ||
  request.method === "project.create.confirm" ||
  request.method === "project.rename.preview" ||
  request.method === "project.rename.confirm";
export const parseProjectMetadataRequest = (
  raw: unknown,
): ProjectMetadataRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isProjectMetadataRequest(value))
    throw new TypeError("Expected a Project metadata request.");
  return value;
};
export const parseProjectMetadataResult = (
  raw: unknown,
): ProjectMetadataResult => {
  const value = localNodeSuccessResultSchema.parse(raw);
  if (
    value.method === "project.create.preview" ||
    value.method === "project.create.confirm" ||
    value.method === "project.rename.preview" ||
    value.method === "project.rename.confirm"
  )
    return value;
  throw new TypeError("Expected a Project metadata result.");
};

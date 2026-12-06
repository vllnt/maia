import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";

const METHODS: ReadonlySet<string> = new Set([
  "project.archive.confirm",
  "project.archive.preview",
  "project.create.confirm",
  "project.create.preview",
  "project.rename.confirm",
  "project.rename.preview",
  "project.restore.confirm",
  "project.restore.preview",
]);
type Method =
  | "project.archive.confirm"
  | "project.archive.preview"
  | "project.create.confirm"
  | "project.create.preview"
  | "project.rename.confirm"
  | "project.rename.preview"
  | "project.restore.confirm"
  | "project.restore.preview";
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
): request is ProjectMetadataRequest => METHODS.has(request.method);
export const parseProjectMetadataRequest = (
  raw: unknown,
): ProjectMetadataRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isProjectMetadataRequest(value))
    throw new TypeError("Expected a Project metadata request.");
  return value;
};
const isProjectMetadataResult = (
  value: LocalNodeSuccessResult,
): value is ProjectMetadataResult => METHODS.has(value.method);
export const parseProjectMetadataResult = (
  raw: unknown,
): ProjectMetadataResult => {
  const value = localNodeSuccessResultSchema.parse(raw);
  if (isProjectMetadataResult(value)) return value;
  throw new TypeError("Expected a Project metadata result.");
};

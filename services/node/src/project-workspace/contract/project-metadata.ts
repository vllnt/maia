import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";

const METHOD_LIST = [
  "project.archive.confirm",
  "project.archive.preview",
  "project.create.confirm",
  "project.create.preview",
  "project.rename.confirm",
  "project.rename.preview",
  "project.restore.confirm",
  "project.restore.preview",
] as const;
type Method = (typeof METHOD_LIST)[number];
const METHODS: ReadonlySet<string> = new Set(METHOD_LIST);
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

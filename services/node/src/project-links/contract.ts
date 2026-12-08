import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";

export type ProjectLinksRequest = Extract<
  LocalNodeRequestPayload,
  { method: `project.links.${string}` }
>;
export type ProjectLinksResult = Extract<
  LocalNodeSuccessResult,
  { method: `project.links.${string}` }
>;

const isProjectLinksMethod = (method: string): boolean =>
  method.startsWith("project.links.");

export const parseProjectLinksRequest = (raw: unknown): ProjectLinksRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isProjectLinksMethod(value.method))
    throw new TypeError("Expected a Project link request.");
  return value as ProjectLinksRequest;
};

export const parseProjectLinksResult = (raw: unknown): ProjectLinksResult => {
  const value = localNodeSuccessResultSchema.parse(raw);
  if (!isProjectLinksMethod(value.method))
    throw new TypeError("Expected a Project link result.");
  return value as ProjectLinksResult;
};

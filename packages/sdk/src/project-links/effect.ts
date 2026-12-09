import {
  projectLinkChangeSchema,
  type ProjectLinksChangeConfirmParameters,
  type ProjectLinksChangeConfirmResult,
  projectLinksChangeConfirmResultSchema,
  type ProjectLinksChangePreviewParameters,
  type ProjectLinksChangePreviewResult,
  projectLinksChangePreviewResultSchema,
  type ProjectLinksListParameters,
  type ProjectLinksListResult,
  projectLinksListResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { ProjectLinksClient } from "./project-links.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The Project link response did not match the request.",
    );
};

/** Equal values with any key order, so a trimmed echo still matches. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, nested: unknown) =>
    typeof nested !== "object" || nested === null || Array.isArray(nested)
      ? nested
      : Object.fromEntries(
          Object.entries(nested).toSorted(([left], [right]) =>
            left.localeCompare(right),
          ),
        ),
  );

const sameScope = (
  result: { readonly containerId: string; readonly projectId: string },
  input: { readonly containerId: string; readonly projectId: string },
): boolean =>
  result.containerId === input.containerId &&
  result.projectId === input.projectId;

const parseList = (
  value: unknown,
  input: ProjectLinksListParameters,
): ProjectLinksListResult => {
  const result = projectLinksListResultSchema.parse(value);
  requireMatch(sameScope(result, input));
  return result;
};

const parsePreview = (
  value: unknown,
  input: ProjectLinksChangePreviewParameters,
): ProjectLinksChangePreviewResult => {
  const result = projectLinksChangePreviewResultSchema.parse(value);
  requireMatch(
    sameScope(result, input) &&
      result.commandId === input.commandId &&
      canonical(result.change) ===
        canonical(projectLinkChangeSchema.parse(input.change)),
  );
  return result;
};

/** The confirmed link is in the Project the change named, at the revision it makes. */
const parseConfirm = (
  value: unknown,
  input: ProjectLinksChangeConfirmParameters,
): ProjectLinksChangeConfirmResult => {
  const result = projectLinksChangeConfirmResultSchema.parse(value);
  const change = projectLinkChangeSchema.parse(input.change);
  requireMatch(
    sameScope(result.link, input) &&
      result.commandId === input.commandId &&
      result.inputDigest === input.inputDigest &&
      result.kind === change.kind &&
      (change.kind === "link"
        ? canonical(result.link.target) === canonical(change.target)
        : result.link.linkId === change.linkId &&
          BigInt(result.link.revision) ===
            BigInt(change.expectedRevision) + 1n),
  );
  return result;
};

/** A Project's links on one Node; a confirm with an unknown outcome reports `outcome_unknown`. */
export const makeProjectLinksOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ProjectLinksClient, MaiaClientError | TError> => ({
  confirmProjectLinkChange: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "project.links.change.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  listProjectLinks: (parameters, options) =>
    request(
      { method: "project.links.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  previewProjectLinkChange: (parameters, options) =>
    request(
      { method: "project.links.change.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
});

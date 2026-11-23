import {
  type SkillsSyncConfirmParameters,
  skillsSyncConfirmResultSchema,
  type SkillsSyncPreviewParameters,
  skillsSyncPreviewResultSchema,
  skillsSyncShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { SkillsSyncClient } from "./skills-sync.js";

type Change = SkillsSyncPreviewParameters["change"];

/** A response must answer the change the client sent: the same kind and, for a set, the same digest. */
const answers = (
  input: { readonly change: Change; readonly workspace: string },
  result: {
    readonly digest: string;
    readonly kind: string;
    readonly workspace: string;
  },
): boolean =>
  result.workspace === input.workspace &&
  result.kind === input.change.kind &&
  (input.change.kind === "rollback" ||
    result.digest === input.change.set.digest);

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The skills sync response did not match the request.",
    );
};

const parseConfirm = (value: unknown, input: SkillsSyncConfirmParameters) => {
  const result = skillsSyncConfirmResultSchema.parse(value);
  requireMatch(
    answers(input, result) &&
      BigInt(result.revision) === BigInt(input.revision) + 1n,
  );
  return result;
};

const parsePreview = (value: unknown, input: SkillsSyncPreviewParameters) => {
  const result = skillsSyncPreviewResultSchema.parse(value);
  requireMatch(
    answers(input, result) &&
      result.commandId === input.commandId &&
      result.workspace === input.workspace,
  );
  return result;
};

/** The digest-pinned skills set of one Node; a confirm with an unknown outcome reports `outcome_unknown`. */
export const makeSkillsSyncOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<SkillsSyncClient, MaiaClientError | TError> => ({
  confirmSkillsSync: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "skills.sync.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewSkillsSync: (parameters, options) =>
    request(
      { method: "skills.sync.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
  showSkillsSync: (parameters, options) =>
    request(
      { method: "skills.sync.show", parameters },
      skillsSyncShowResultSchema,
      options,
    ),
});

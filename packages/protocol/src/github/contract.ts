import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  connectionGithubCreateParametersEffectSchema,
  connectionGithubCreateResultEffectSchema,
  connectionGithubRevokeParametersEffectSchema,
  connectionGithubRevokeResultEffectSchema,
  connectionGithubShowParametersEffectSchema,
  connectionGithubShowResultEffectSchema,
  githubConnectionEffectSchema,
  MAX_PR_LINKS_PER_SESSION as maximumLinksPerSession,
  prLinkEffectSchema,
  prLinkParametersEffectSchema,
  prLinkResultEffectSchema,
  prStatusParametersEffectSchema,
  prStatusResultEffectSchema,
  prUnlinkParametersEffectSchema,
  prUnlinkResultEffectSchema,
  prWatchParametersEffectSchema,
  prWatchResultEffectSchema,
  prWebUrlEffectSchema,
  pullRequestOfUrl as partsOfUrl,
} from "./effect-schema.js";
import type { PrMergeRequest } from "./merge/index.js";

/**
 * The repository (`owner/name`) and number a pull request's address on
 * github.com names, or nothing for any other text; `pr.link` takes either.
 */
export const pullRequestOfUrl = (
  url: string,
): undefined | { readonly number: number; readonly repository: string } =>
  partsOfUrl(url);

export const MAX_PR_LINKS_PER_SESSION: number = maximumLinksPerSession;

/**
 * The change stream of a Session's pull requests: a record names the Session
 * by its ID, and the revision moves whenever what `pr.status` answers for it
 * changes: a link, a watch change, a changed reading or a new wake.
 */
export const SESSION_PR_AGGREGATE_TYPE = "session-pr";

export const githubConnectionSchema = makeEffectRuntimeSchema(
  githubConnectionEffectSchema,
);
export type GithubConnection = InferRuntimeSchema<
  typeof githubConnectionSchema
>;
export const prLinkSchema = makeEffectRuntimeSchema(prLinkEffectSchema);
export type PrLink = InferRuntimeSchema<typeof prLinkSchema>;
/**
 * The grammar of `webUrl` in a `pr.status` reading. The Node checks the
 * address its code host gave against it and leaves out one that fails, so a
 * bad address never costs the reading.
 */
export const prWebUrlSchema = makeEffectRuntimeSchema(prWebUrlEffectSchema);

export const connectionGithubCreateParametersSchema = makeEffectRuntimeSchema(
  connectionGithubCreateParametersEffectSchema,
);
export type ConnectionGithubCreateParameters = InferRuntimeSchema<
  typeof connectionGithubCreateParametersSchema
>;
export const connectionGithubCreateResultSchema = makeEffectRuntimeSchema(
  connectionGithubCreateResultEffectSchema,
);
export type ConnectionGithubCreateResult = InferRuntimeSchema<
  typeof connectionGithubCreateResultSchema
>;

export const connectionGithubShowParametersSchema = makeEffectRuntimeSchema(
  connectionGithubShowParametersEffectSchema,
);
export type ConnectionGithubShowParameters = InferRuntimeSchema<
  typeof connectionGithubShowParametersSchema
>;
export const connectionGithubShowResultSchema = makeEffectRuntimeSchema(
  connectionGithubShowResultEffectSchema,
);
export type ConnectionGithubShowResult = InferRuntimeSchema<
  typeof connectionGithubShowResultSchema
>;

export const connectionGithubRevokeParametersSchema = makeEffectRuntimeSchema(
  connectionGithubRevokeParametersEffectSchema,
);
export type ConnectionGithubRevokeParameters = InferRuntimeSchema<
  typeof connectionGithubRevokeParametersSchema
>;
export const connectionGithubRevokeResultSchema = makeEffectRuntimeSchema(
  connectionGithubRevokeResultEffectSchema,
);
export type ConnectionGithubRevokeResult = InferRuntimeSchema<
  typeof connectionGithubRevokeResultSchema
>;

export const prLinkParametersSchema = makeEffectRuntimeSchema(
  prLinkParametersEffectSchema,
);
export type PrLinkParameters = InferRuntimeSchema<
  typeof prLinkParametersSchema
>;
export const prLinkResultSchema = makeEffectRuntimeSchema(
  prLinkResultEffectSchema,
);
export type PrLinkResult = InferRuntimeSchema<typeof prLinkResultSchema>;

export const prStatusParametersSchema = makeEffectRuntimeSchema(
  prStatusParametersEffectSchema,
);
export type PrStatusParameters = InferRuntimeSchema<
  typeof prStatusParametersSchema
>;
export const prStatusResultSchema = makeEffectRuntimeSchema(
  prStatusResultEffectSchema,
);
export type PrStatusResult = InferRuntimeSchema<typeof prStatusResultSchema>;

export const prUnlinkParametersSchema = makeEffectRuntimeSchema(
  prUnlinkParametersEffectSchema,
);
export type PrUnlinkParameters = InferRuntimeSchema<
  typeof prUnlinkParametersSchema
>;
export const prUnlinkResultSchema = makeEffectRuntimeSchema(
  prUnlinkResultEffectSchema,
);
export type PrUnlinkResult = InferRuntimeSchema<typeof prUnlinkResultSchema>;

export const prWatchParametersSchema = makeEffectRuntimeSchema(
  prWatchParametersEffectSchema,
);
export type PrWatchParameters = InferRuntimeSchema<
  typeof prWatchParametersSchema
>;
export const prWatchResultSchema = makeEffectRuntimeSchema(
  prWatchResultEffectSchema,
);
export type PrWatchResult = InferRuntimeSchema<typeof prWatchResultSchema>;

/** Every pull request call the Node takes, either merge step included. */
export type PullRequestRequestPayload =
  | PrMergeRequest
  | { readonly method: "pr.link"; readonly parameters: PrLinkParameters }
  | { readonly method: "pr.status"; readonly parameters: PrStatusParameters }
  | { readonly method: "pr.unlink"; readonly parameters: PrUnlinkParameters }
  | { readonly method: "pr.watch"; readonly parameters: PrWatchParameters };

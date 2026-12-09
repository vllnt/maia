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
  MAX_PR_CHECK_LOG_TAIL_BYTES as maximumLogTailBytes,
  MAX_PR_CHECK_LOG_TOTAL_BYTES as maximumLogTotalBytes,
  MAX_PR_CHECK_LOGS as maximumLogs,
  MAX_PR_LINKS_PER_SESSION as maximumLinksPerSession,
  PR_CHECK_RERUN_AGGREGATE_TYPE as rerunAggregateType,
  prChecksLogReadParametersEffectSchema,
  prChecksLogReadResultEffectSchema,
  prChecksRerunConfirmParametersEffectSchema,
  prChecksRerunConfirmResultEffectSchema,
  prChecksRerunPreviewParametersEffectSchema,
  prChecksRerunPreviewResultEffectSchema,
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
import type { PrMergeRequest, PrMergeResult } from "./merge/index.js";

/**
 * The repository (`owner/name`) and number a pull request's address on
 * github.com names, or nothing for any other text; `pr.link` takes either.
 */
export const pullRequestOfUrl = (
  url: string,
): undefined | { readonly number: number; readonly repository: string } =>
  partsOfUrl(url);

export const MAX_PR_LINKS_PER_SESSION: number = maximumLinksPerSession;
/** The run tails one check log read answers, at most. */
export const MAX_PR_CHECK_LOGS: number = maximumLogs;
/** The bytes of one run's log tail, at most. */
export const MAX_PR_CHECK_LOG_TAIL_BYTES: number = maximumLogTailBytes;
/** The bytes of every tail of one read together, at most. */
export const MAX_PR_CHECK_LOG_TOTAL_BYTES: number = maximumLogTotalBytes;
/** The receipt target of a check rerun: one stream per link and head commit. */
export const PR_CHECK_RERUN_AGGREGATE_TYPE: string = rerunAggregateType;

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

export const prChecksLogReadParametersSchema = makeEffectRuntimeSchema(
  prChecksLogReadParametersEffectSchema,
);
export type PrChecksLogReadParameters = InferRuntimeSchema<
  typeof prChecksLogReadParametersSchema
>;
export const prChecksLogReadResultSchema = makeEffectRuntimeSchema(
  prChecksLogReadResultEffectSchema,
);
export type PrChecksLogReadResult = InferRuntimeSchema<
  typeof prChecksLogReadResultSchema
>;

export const prChecksRerunPreviewParametersSchema = makeEffectRuntimeSchema(
  prChecksRerunPreviewParametersEffectSchema,
);
export type PrChecksRerunPreviewParameters = InferRuntimeSchema<
  typeof prChecksRerunPreviewParametersSchema
>;
export const prChecksRerunPreviewResultSchema = makeEffectRuntimeSchema(
  prChecksRerunPreviewResultEffectSchema,
);
export type PrChecksRerunPreviewResult = InferRuntimeSchema<
  typeof prChecksRerunPreviewResultSchema
>;

export const prChecksRerunConfirmParametersSchema = makeEffectRuntimeSchema(
  prChecksRerunConfirmParametersEffectSchema,
);
export type PrChecksRerunConfirmParameters = InferRuntimeSchema<
  typeof prChecksRerunConfirmParametersSchema
>;
export const prChecksRerunConfirmResultSchema = makeEffectRuntimeSchema(
  prChecksRerunConfirmResultEffectSchema,
);
export type PrChecksRerunConfirmResult = InferRuntimeSchema<
  typeof prChecksRerunConfirmResultSchema
>;

/** The local Node's GitHub requests: Connections, a Session's pull request links, their checks and a merge. */
export type GithubRequestPayload =
  | PrMergeRequest
  | {
      readonly method: "connection.github.create";
      readonly parameters: ConnectionGithubCreateParameters;
    }
  | {
      readonly method: "connection.github.revoke";
      readonly parameters: ConnectionGithubRevokeParameters;
    }
  | {
      readonly method: "connection.github.show";
      readonly parameters: ConnectionGithubShowParameters;
    }
  | {
      readonly method: "pr.checks.log.read";
      readonly parameters: PrChecksLogReadParameters;
    }
  | {
      readonly method: "pr.checks.rerun.confirm";
      readonly parameters: PrChecksRerunConfirmParameters;
    }
  | {
      readonly method: "pr.checks.rerun.preview";
      readonly parameters: PrChecksRerunPreviewParameters;
    }
  | {
      readonly method: "pr.link";
      readonly parameters: PrLinkParameters;
    }
  | {
      readonly method: "pr.status";
      readonly parameters: PrStatusParameters;
    }
  | {
      readonly method: "pr.unlink";
      readonly parameters: PrUnlinkParameters;
    }
  | {
      readonly method: "pr.watch";
      readonly parameters: PrWatchParameters;
    };

export type GithubResultPayload =
  | ConnectionGithubCreateResult
  | ConnectionGithubRevokeResult
  | ConnectionGithubShowResult
  | PrChecksLogReadResult
  | PrChecksRerunConfirmResult
  | PrChecksRerunPreviewResult
  | PrLinkResult
  | PrMergeResult
  | PrStatusResult
  | PrUnlinkResult
  | PrWatchResult;

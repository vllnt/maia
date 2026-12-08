import { Data, type Effect } from "effect";

/** Why a read of GitHub failed, in the terms `pr status` shows. */
export type ReadFailureReason =
  "not_found" | "rate_limited" | "unauthorized" | "unavailable";

export class GithubReadFailure extends Data.TaggedError("GithubReadFailure")<{
  readonly reason: ReadFailureReason;
}> {}

/** One GET of the REST API by path and query, answering the body's text. */
export type GithubGetText = (
  path: string,
) => Effect.Effect<string, GithubReadFailure>;

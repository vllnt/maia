import type { HomeRow } from "./list";

/**
 * Retry on a failed row. The Node pairs no operation that runs a failed
 * turn again (no `turn.retry` or `turn.rerun`), so Retry starts a Session
 * whose runtime failed again (`session.resume`, through the Resume control)
 * and opens the Session with its composer holding a retry message for the
 * person to send. It never reports a success it did not see.
 * `retry.test.ts` reads the registry and fails once a paired retry
 * operation appears, so the row can call it then.
 */
export type RetryPlan = {
  /** The message the composer holds; the person sends it. */
  readonly draft: string;
  readonly kind: "open-prefilled";
};

/** Method names that would run a failed turn again, as `retry.test.ts` looks for them. */
export const RETRY_METHOD =
  /^(?:session|turn)\.(?:retry|re(?:send|submit|run))(?:\.|$)/u;

/** The plan for a failed row's Retry. */
export const retryPlanOf = (row: Pick<HomeRow, "failure">): RetryPlan => ({
  draft:
    row.failure === undefined
      ? "Try the last step again."
      : `Try the last step again. It stopped on: ${row.failure}`,
  kind: "open-prefilled",
});

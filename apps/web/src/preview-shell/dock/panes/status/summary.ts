import type { CheckRow, CheckStatus, PullRequestView } from "../..";

/** Checks by status: the shape `pr.status` reports (`failed`, `passed`, `pending`), plus running and skipped. */
export type CheckSummary = Readonly<Record<CheckStatus, number>>;

export const checkSummaryOf = (checks: readonly CheckRow[]): CheckSummary => ({
  failed: checks.filter(({ status }) => status === "failed").length,
  passed: checks.filter(({ status }) => status === "passed").length,
  pending: checks.filter(({ status }) => status === "pending").length,
  running: checks.filter(({ status }) => status === "running").length,
  skipped: checks.filter(({ status }) => status === "skipped").length,
});

/** One line for the checks: `1 failing, 1 running, 1 pending, 2 passed`; skipped checks stay out of it. */
export const checkLineOf = (summary: CheckSummary) => {
  const parts = [
    summary.failed > 0 ? `${String(summary.failed)} failing` : "",
    summary.running > 0 ? `${String(summary.running)} running` : "",
    summary.pending > 0 ? `${String(summary.pending)} pending` : "",
    summary.passed > 0 ? `${String(summary.passed)} passed` : "",
  ].filter((part) => part !== "");
  return parts.length === 0 ? "No checks" : parts.join(", ");
};

/** The status of a whole run: any failure fails it, else a running check keeps it running, then a pending one pending. */
export const overallOf = (summary: CheckSummary): CheckStatus => {
  if (summary.failed > 0) return "failed";
  if (summary.running > 0) return "running";
  if (summary.pending > 0) return "pending";
  if (summary.passed > 0) return "passed";
  return "skipped";
};

/**
 * Whether the pull request could merge, and the first reason it cannot. The
 * Node merges after a person confirms it (`pr.merge.*`), but this pane has no
 * merge placement yet, so the button stays off and names the CLI command once
 * nothing else blocks it.
 */
export const mergeBlockerOf = (view: PullRequestView): string => {
  if (view.state !== "open") return `The pull request is ${view.state}.`;
  if (view.mergeable === "conflicting") return "Resolve the conflicts first.";
  const { failed, pending, running } = checkSummaryOf(view.checks);
  const unfinished = pending + running;
  if (failed > 0)
    return `${String(failed)} failing check${failed === 1 ? "" : "s"}.`;
  if (unfinished > 0)
    return `${String(unfinished)} check${unfinished === 1 ? "" : "s"} not finished.`;
  if (view.reviews.some(({ state }) => state === "changes-requested"))
    return "A reviewer asked for changes.";
  return "Merge it with maia pr merge; this pane does not merge yet.";
};

/**
 * A pull request's address as a link target: an `http:` or `https:` URL as
 * the Node gave it, else none. The address comes from the code host, so a
 * `javascript:` or `data:` one never becomes a link the person can open.
 */
export const webLinkOf = (url: string): string | undefined => {
  if (!URL.canParse(url)) return;
  const { protocol } = new URL(url);
  return protocol === "https:" || protocol === "http:" ? url : undefined;
};

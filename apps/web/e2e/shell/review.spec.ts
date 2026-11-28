import { test } from "@playwright/test";

/**
 * Review and ship on a signed-in Node: the Changes pane on `session.diff`,
 * comments sent with `turn.send`, the Pull request pane on `pr.status`,
 * `pr.watch` and `pr.link`, the panel's review lanes and branch grouping,
 * and the Session header's git chips. These stubs wait on a seeded Node
 * Session with a worktree, a diff and a linked pull request; each names the
 * steps its test runs.
 */
const WIDTHS = [1440, 1024, 768, 390] as const;

test.describe("review and ship", () => {
  WIDTHS.map((width) => {
    test.fixme(
      `the Changes pane lists files and diffs at ${String(width)} px`,
      { tag: "@flow:review-changes" },
      () => {
        // Open a Session with a worktree, open Changes from "+" in the right
        // panel, then in the bottom panel. Expect the file list with +/− counts,
        // every file's diff below, a fold on each header, and at 390 px the
        // pane full screen. No console errors, no horizontal overflow.
      },
    );
  });

  test.fixme(
    "a large file opens folded and unfolds on request",
    { tag: "@flow:review-changes" },
    () => {
      // Seed a file over 400 changed lines. Expect "Large file folded: show N
      // lines"; a click shows its lines.
    },
  );

  test.fixme(
    "comments on picked lines go to the Session as one message",
    { tag: "@flow:review-comments" },
    () => {
      // Click a line number, Shift-click a second, write a comment, add a
      // second on another file, press "Send comments". Expect one queued
      // message holding both, the bar saying "Sent 2 comments", the drafts gone.
    },
  );

  test.fixme(
    "a refused send brings the comments back with the Node's words",
    { tag: "@flow:review-comments" },
    () => {
      // Make turn.send refuse (an archived Session). Expect the drafts back and
      // the Node's words in an alert.
    },
  );

  test.fixme(
    "a chat file link opens Changes at that file and line",
    { tag: "@flow:review-changes" },
    () => {
      // Click a file link in the transcript twice with the pane scrolled away.
      // Expect Changes open, the file unfolded and the line in view each time.
    },
  );

  test.fixme(
    "the watch switch turns Watch CI and fix on and off",
    { tag: "@flow:review-pull-request" },
    () => {
      // Open Pull request on a Session with an open linked pull request. Flip
      // the switch; expect it on at once and still on after the next read.
      // Make pr.watch refuse; expect the switch back off and the Node's words.
    },
  );

  test.fixme(
    "an existing pull request links by owner/name#12",
    { tag: "@flow:review-pull-request" },
    () => {
      // Type an invalid ref: expect the hint and a disabled Link. Type a valid
      // one and press Link: expect the card after the next read.
    },
  );

  test.fixme(
    "the Sessions panel shows Ready for review, Landing and badges",
    { tag: "@flow:review-pull-request" },
    () => {
      // Seed one idle Session with an open, settled pull request and one with a
      // watched one. Expect them under "Ready for review" and "Landing", each
      // row with its #number badge.
    },
  );

  test.fixme(
    "the view menu groups Sessions by branch",
    { tag: "@flow:review-pull-request" },
    () => {
      // Pick Group by › Branch. Expect one monospace section per branch, then
      // "No branch".
    },
  );

  test.fixme(
    "the Session header shows branch, base and changed-file chips",
    { tag: "@flow:review-changes" },
    () => {
      // Expect the branch ← base chip at 1440 px, the "N +a −d" chip at 768 px
      // and up, none at 390 px; each chip opens its pane.
    },
  );
});

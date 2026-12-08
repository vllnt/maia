import { AlertDialog } from "@vllnt/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { entryOf } from "../testing/session-fixtures";

import { Actions, SessionRecord } from "./details";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const WORKTREE = {
  baseRef: "main",
  baseRevision: "0123456789abcdef",
  branch: "maia/fix-flaky-test",
  setup: "none",
  state: "active",
} as const;

const record = (fields: Parameters<typeof entryOf>[0]) =>
  renderToStaticMarkup(<SessionRecord entry={entryOf(fields)} />);

const actions = (fields: Parameters<typeof entryOf>[0], busy = false) =>
  renderToStaticMarkup(
    <AlertDialog>
      <Actions
        busy={busy}
        entry={entryOf(fields)}
        onArchive={ignore}
        onRename={ignore}
        onStop={ignore}
      />
    </AlertDialog>,
  );

describe("the Session record", () => {
  it("shows the worktree, branch and base ref the record carries", () => {
    const markup = record({ status: "working", worktree: WORKTREE });
    expect(markup).toContain(">maia/fix-flaky-test</code>");
    expect(markup).toContain(">main</code>");
    expect(markup).toContain(">0123456</span>");
    expect(markup).toContain(">active</dd>");
    expect(markup).toContain(">working</dd>");
  });

  it("names a recovery in place of the starting status the Node reports for it", () => {
    const recovering = { state: "recovering", status: "starting" } as const;
    expect(record(recovering)).toContain(">recovering</dd>");
    expect(
      record({
        ...recovering,
        recovery: { code: "recovery_exhausted", message: "Gave up." },
      }),
    ).toContain(">recovery stopped</dd>");
    expect(record({ status: "starting" })).toContain(">starting</dd>");
  });

  it("shows the harness, model and effort only when the record carries them", () => {
    const bare = record({});
    ["Harness", "Model", "Effort", "Branch", "Worktree"].forEach((label) => {
      expect(bare).not.toContain(`>${label}</dt>`);
    });
    const full = record({
      executor: {
        connectionId: "connection_one",
        effort: "high",
        kind: "claude-code",
        model: "opus",
      },
    });
    expect(full).toContain(">claude-code</dd>");
    expect(full).toContain(">opus</dd>");
    expect(full).toContain(">high</dd>");
  });

  it("makes up no held tasks and no goal", () => {
    const markup = record({ worktree: WORKTREE });
    expect(markup).not.toMatch(/held|goal/iu);
  });
});

describe("the Session actions", () => {
  it("offers Rename, Stop and Archive", () => {
    const markup = actions({});
    ["Rename", "Stop", "Archive"].forEach((label) => {
      expect(markup).toContain(`>${label}</button>`);
    });
  });

  it("turns Stop off for a Session that has stopped, and Archive off when its worktree is gone", () => {
    const stopped = actions({ state: "stopped" });
    expect(stopped).toMatch(/<button[^>]*\sdisabled=""[^>]*>Stop<\/button>/u);
    const gone = actions({ worktree: { ...WORKTREE, state: "removed" } });
    expect(gone).toMatch(/<button[^>]*\sdisabled=""[^>]*>Archive<\/button>/u);
    expect(gone).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>Stop<\/button>/u);
  });

  it("turns every command off while one runs", () => {
    const markup = actions({}, true);
    expect(markup.match(/<button[^>]*\sdisabled=""/gu)).toHaveLength(3);
  });
});

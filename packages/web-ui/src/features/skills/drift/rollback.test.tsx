import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  BLOCKED,
  CLEAN,
  digest,
  IDLE,
  previewOf,
  RECEIPT,
} from "../testing/skills-fixtures.js";

import type { RollbackState } from "./operations.js";
import {
  blocked,
  RollbackView,
  type RollbackViewProps,
  statusText,
} from "./rollback.js";

const view = (props: Partial<RollbackViewProps> = {}) =>
  renderToStaticMarkup(
    <RollbackView
      onClose={vi.fn()}
      onConfirm={vi.fn()}
      onPreview={vi.fn()}
      onRetry={vi.fn()}
      previousDigest={digest("8")}
      state={IDLE}
      {...props}
    />,
  );

const status = (html: string): string =>
  (/<p aria-live="polite"[^>]*>([^<]*)<\/p>/u.exec(html)?.[1] ?? "").replaceAll(
    "&#x27;",
    "'",
  );

describe("the rollback before a preview", () => {
  it("offers a preview of the set the Workspace pinned before its current one", () => {
    const html = view();
    expect(html).toContain("Restores the set this Workspace pinned before");
    expect(html).toContain("sha256:888888888888");
    expect(html).toMatch(/<button[^>]*>Preview rollback<\/button>/u);
    expect(html).not.toContain("Confirm rollback");
  });

  it("offers nothing to restore when the Workspace has no earlier set", () => {
    const html = view({ previousDigest: undefined });
    expect(html).toContain("This Workspace has no earlier set to restore.");
    expect(html).not.toContain("Preview rollback");
  });

  it("disables the preview button while the Node previews", () => {
    expect(view({ state: { status: "previewing" } })).toMatch(
      /<button disabled=""[^>]*>Preview rollback<\/button>/u,
    );
  });
});

describe("the preview of a rollback that nothing blocks", () => {
  const html = view({ state: { preview: CLEAN, status: "previewed" } });

  it("lists each change and offers the explicit confirmation", () => {
    expect(html).toContain("Rollback preview");
    expect(html).toContain("<strong>lint</strong>");
    expect(html).toContain("Update ");
    expect(html).toContain("Remove ");
    expect(html).toMatch(/<button[^>]*>Confirm rollback<\/button>/u);
    expect(html).not.toContain("Local edits block");
  });

  it("says so when the folder already holds the earlier set", () => {
    const same = view({ state: { preview: previewOf(), status: "previewed" } });
    expect(same).toContain(
      "No skill changes: this Node&#x27;s folder already holds the earlier set.",
    );
  });

  it("names the set it restores, the revision it binds and when it expires", () => {
    expect(html).toContain("sha256:888888888888");
    expect(html).toContain("2026-11-23 09:05 UTC");
    expect(status(html)).toBe("Preview ready. Review it before you confirm.");
  });

  it("disables both buttons while the confirmation is in flight", () => {
    const busy = view({ state: { preview: CLEAN, status: "confirming" } });
    expect(busy.match(/<button disabled=""/gu)).toHaveLength(2);
    expect(status(busy)).toBe("Restoring the earlier set…");
  });
});

describe("the preview of a rollback that local edits block", () => {
  const html = view({ state: { preview: BLOCKED, status: "previewed" } });

  it("lists every skill whose local state is in the way, before any confirmation", () => {
    expect(html).toContain("Local edits block this rollback (2 skills)");
    expect(html).toContain(
      "<strong>lint</strong>: Edited here. The earlier set holds a different version.",
    );
    expect(html).toContain(
      "<strong>deploy</strong>: Missing here. The earlier set holds it.",
    );
  });

  it("does not say the folder already holds the earlier set, which a local edit makes untrue", () => {
    expect(html).not.toContain("No skill changes");
  });

  it("says the Node keeps the edits, and offers no confirmation", () => {
    expect(html).toContain("The Node never overwrites a local edit");
    expect(html).not.toContain("Confirm rollback");
    expect(html).toMatch(/<button[^>]*>Preview again<\/button>/u);
  });

  it("is blocked by one conflict and by no other plan", () => {
    expect(blocked(BLOCKED.plan)).toBe(true);
    expect(blocked(CLEAN.plan)).toBe(false);
  });
});

describe("a rollback that ends", () => {
  it("says what was restored, as which revision, under which receipt", () => {
    const html = view({ state: { receipt: RECEIPT, status: "done" } });
    expect(status(html)).toBe(
      "Restored sha256:888888888888 as revision 3. Receipt receipt_skills.",
    );
  });

  it("shows a refused confirmation and returns to the preview button", () => {
    const refused: RollbackState = {
      reason: "conflict",
      stage: "confirm",
      status: "failed",
    };
    const html = view({ state: refused });
    expect(status(html)).toBe(
      "The Workspace's pin changed since the preview, or the preview expired. Preview again.",
    );
    expect(html).toContain('data-status="failed"');
    expect(html).toMatch(/<button[^>]*>Preview rollback<\/button>/u);
  });

  it("keeps the preview and offers a retry after a confirmation the Node did not answer", () => {
    const html = view({
      state: {
        preview: CLEAN,
        reason: "offline",
        stage: "confirm",
        status: "failed",
      },
    });
    expect(html).toMatch(/<button[^>]*>Try again<\/button>/u);
    expect(html).not.toContain("Confirm rollback");
    expect(
      statusText({ reason: "offline", stage: "confirm", status: "failed" }),
    ).toMatch(/may already be recorded/u);
  });
});

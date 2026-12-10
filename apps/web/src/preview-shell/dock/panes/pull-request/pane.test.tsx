import { Effect, Layer } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Clipboard, CopyFailed } from "../../../../clipboard";
import { TOUCH_TARGET } from "../../../../rows";
import type { PullRequestView } from "../..";

import {
  checkoutCommandOf,
  copyCommandEffect,
  nextPrTab,
  PrHeader,
  PrTabs,
  PullRequestPane,
} from "./pane";

const VIEW: PullRequestView = {
  base: "main",
  branch: "fix/panel",
  checks: [{ id: "check_1", name: "ci", status: "passed" }],
  headSha: "1234567890abcdef",
  mergeable: "mergeable",
  number: 42,
  repository: "example/app",
  reviews: [],
  state: "open",
  title: "Ship PR panel",
  url: "https://github.com/example/app/pull/42",
};

describe("PullRequestPane and PrHeader", () => {
  it("renders safe links, status badge, branch and checkout command, and refuses unsafe URLs", () => {
    const safe = renderToStaticMarkup(<PullRequestPane view={VIEW} />);
    expect(safe).toContain('href="https://github.com/example/app/pull/42"');
    expect(safe).toContain("Ship PR panel");
    expect(safe).toContain("Open");
    expect(safe).toContain("gh pr checkout 42");
    expect(safe).toContain("main ← fix/panel");
    expect(safe).toContain(TOUCH_TARGET);

    const unsafeMarkup = [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
    ].map((url) =>
      renderToStaticMarkup(<PullRequestPane view={{ ...VIEW, url }} />),
    );
    expect(
      unsafeMarkup.every((html) => !html.includes('href="javascript:')),
    ).toBe(true);
    expect(unsafeMarkup.every((html) => !html.includes('href="data:'))).toBe(
      true,
    );
    expect(
      unsafeMarkup.every((html) => !html.includes("Open pull request")),
    ).toBe(true);
  });

  it("renders multi-PR switcher pills and polite live region in PrHeader", () => {
    const html = renderToStaticMarkup(
      <PrHeader
        activeLinkId="link_2"
        data={{
          number: 12,
          repository: "example/app",
          state: "draft",
          title: "Draft PR",
          updatedAt: "2026-12-01T10:00:00.000Z",
          updatedLabel: "5m ago",
          url: "https://github.com/example/app/pull/12",
        }}
        links={[
          { id: "link_1", number: 11 },
          { id: "link_2", number: 12 },
        ]}
        onSelectLink={() => {
          // Static render test.
        }}
      />,
    );
    expect(html).toContain("Updated 5m ago");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("#11");
    expect(html).toContain("#12");
    expect(html).toContain('aria-live="polite"');
  });
});

describe("checkout command copy Effect", () => {
  it("copies gh pr checkout N through Effect Clipboard and reports failure politely", async () => {
    const copied: string[] = [];
    const okLayer = Layer.succeed(Clipboard, {
      write: (text) =>
        Effect.sync(() => {
          copied.push(text);
        }),
    });
    const command = checkoutCommandOf(12);
    expect(command).toBe("gh pr checkout 12");
    const ok = await Effect.runPromise(
      copyCommandEffect(command, command).pipe(Effect.provide(okLayer)),
    );
    expect(ok).toBe("Copied gh pr checkout 12.");
    expect(copied).toEqual(["gh pr checkout 12"]);

    const failLayer = Layer.succeed(Clipboard, {
      write: () => Effect.fail(new CopyFailed({ cause: "denied" })),
    });
    const failed = await Effect.runPromise(
      copyCommandEffect(command, command).pipe(Effect.provide(failLayer)),
    );
    expect(failed).toBe("Could not copy gh pr checkout 12.");
  });
});

describe("PrTabs keyboard navigation and ARIA contract", () => {
  it("wraps ArrowRight/ArrowLeft and jumps Home/End across Summary, Timeline, Code", () => {
    expect(nextPrTab("summary", "ArrowRight")).toBe("timeline");
    expect(nextPrTab("timeline", "ArrowRight")).toBe("code");
    expect(nextPrTab("code", "ArrowRight")).toBe("summary");
    expect(nextPrTab("summary", "ArrowLeft")).toBe("code");
    expect(nextPrTab("code", "Home")).toBe("summary");
    expect(nextPrTab("summary", "End")).toBe("code");
    expect(nextPrTab("summary", "Enter")).toBeUndefined();
  });

  it("renders horizontal tablist with roving tabIndex and 44px coarse touch targets", () => {
    const html = renderToStaticMarkup(
      <PrTabs
        active="timeline"
        onSelect={() => {
          // Static render test.
        }}
      >
        <div>Body</div>
      </PrTabs>,
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-orientation="horizontal"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain("[@media(pointer:coarse)]:min-h-11");
  });
});

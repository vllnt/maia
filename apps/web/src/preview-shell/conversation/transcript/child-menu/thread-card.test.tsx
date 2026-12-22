import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ChildSessionRef } from "../../..";

import { ThreadCard } from "./thread-card";

const PLAIN: ChildSessionRef = {
  executor: "alpha",
  id: "child-1",
  title: "Refactor the day view",
};
const LOGO: ChildSessionRef = { ...PLAIN, executorId: EXECUTOR_IDS.codex };

const html = (
  session: ChildSessionRef,
  extra: { hrefOf?: (id: string) => string; running?: boolean } = {},
) => renderToStaticMarkup(<ThreadCard {...extra} session={session} />);

describe("ThreadCard", () => {
  it("names the Session and offers to open it", () => {
    const card = html(PLAIN);
    expect(card).toContain("Refactor the day view");
    expect(card).toContain('aria-label="Open Session: Refactor the day view"');
  });

  it("is a bordered card, not an inline row", () => {
    expect(html(PLAIN)).toContain("rounded-[var(--radius-surface)]");
  });

  it("names the executor beside the logo", () => {
    expect(html(LOGO)).toContain("Session · ");
    expect(html(PLAIN)).not.toContain(" · ");
  });

  it("says Running with the ASCII spinner while the Session runs", () => {
    const card = html(LOGO, { running: true });
    expect(card).toContain("Running");
    expect(card).toContain("ascii-run");
    expect(html(LOGO)).not.toContain("ascii-run");
  });

  it("links to the Session when the frame gives a route", () => {
    const card = html(PLAIN, { hrefOf: (id) => `/s/${id}` });
    expect(card).toContain('href="/s/child-1"');
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SessionGroup, SessionRow } from "../..";

import { SessionsGroups } from "./sessions-groups";

const session = (id: string, patch: Partial<SessionRow> = {}): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id,
  result: "",
  status: "idle",
  statusLine: "Ready for your next message",
  title: `Title of ${id}`,
  when: "1m ago",
  ...patch,
});

const GROUPS: readonly SessionGroup[] = [
  {
    id: "needs-you",
    label: "NEEDS YOU",
    sessions: [
      session("ask", { question: "Pin the version?", status: "needs-you" }),
      session("broken", {
        status: "failed",
        statusLine: "Stopped on an error",
      }),
    ],
  },
  { id: "idle", label: "IDLE", sessions: [session("rest")] },
];

describe("SessionsGroups", () => {
  it("draws the groups with their counts and no header of its own", () => {
    const html = renderToStaticMarkup(<SessionsGroups groups={GROUPS} />);
    expect(html).toContain("NEEDS YOU");
    expect(html).toContain("IDLE");
    expect(html).toContain("Title of ask");
    expect(html).not.toContain("<header");
    expect(html).not.toContain("<h2");
  });

  it("makes each group's heading a button that folds it, every group open at first", () => {
    const html = renderToStaticMarkup(<SessionsGroups groups={GROUPS} />);
    const headings = [...html.matchAll(/<h3[^>]*><button([^>]*)>/gu)].map(
      ([, attributes]) => attributes ?? "",
    );
    expect(headings).toHaveLength(2);
    headings.forEach((attributes) => {
      expect(attributes).toContain('aria-expanded="true"');
      expect(attributes).toMatch(/aria-controls="[^"]+"/u);
    });
    expect(html).toContain("Title of rest");
  });

  it("puts the Needs you chip and the view menu at the top, ahead of the groups", () => {
    const html = renderToStaticMarkup(<SessionsGroups groups={GROUPS} />);
    const chip = html.search(
      /<button[^>]*aria-pressed="false"[^>]*><span>Needs you<\/span><span[^>]*>2<\/span>/u,
    );
    expect(chip).toBeGreaterThan(-1);
    expect(html).toContain("Group, filter and compact the list");
    expect(chip).toBeLessThan(html.indexOf("NEEDS YOU"));
  });

  it("hides the chip when nothing waits on the person but keeps the menu", () => {
    const html = renderToStaticMarkup(
      <SessionsGroups groups={GROUPS.slice(1)} />,
    );
    expect(html).not.toContain("aria-pressed");
    expect(html).toContain("Group, filter and compact the list");
  });

  it("says so, once, when there is no Session", () => {
    const html = renderToStaticMarkup(<SessionsGroups groups={[]} />);
    expect(html).toContain("No Sessions yet.");
    expect(html).not.toContain("<h3");
  });

  it("gives the needs-you row that asks a question its own Answer action", () => {
    const html = renderToStaticMarkup(<SessionsGroups groups={GROUPS} />);
    expect(html).toContain("Pin the version?");
    expect(html.match(/>Answer</gu)).toHaveLength(1);
  });

  it("marks the open Session and makes one row the tab stop", () => {
    const html = renderToStaticMarkup(
      <SessionsGroups groups={GROUPS} selectedSessionId="rest" />,
    );
    expect(html.match(/aria-current="true"/gu)).toHaveLength(1);
    expect(html.match(/tabindex="0"/gu)).toHaveLength(1);
  });

  it("makes every row a real link when the frame gives the Session routes", () => {
    const html = renderToStaticMarkup(
      <SessionsGroups groups={GROUPS} sessionHrefOf={(id) => `/s/${id}`} />,
    );
    expect(html).toContain('href="/s/ask"');
    expect(html).toContain('href="/s/rest"');
    expect(
      renderToStaticMarkup(<SessionsGroups groups={GROUPS} />),
    ).not.toContain("href=");
  });
});
